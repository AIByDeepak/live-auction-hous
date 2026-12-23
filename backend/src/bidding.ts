import { config } from './config.ts';
import { tx, type Client, type Row } from './db.ts';
import { announce, type Line } from './auctioneer.ts';
import { extendedEnd, minNextBid, reserveMet, resolve, type Kind, type State, type VisibleBid } from './engine.ts';

export const MAX_CENTS = 100_000_000; // $1,000,000

const toState = (a: Row): State => ({
  startPrice: a.start_price_cents, reserve: a.reserve_cents,
  price: a.price_cents, leaderId: a.leader_id, leaderMax: a.leader_max_cents,
});

/** Everything the room may see. Never includes a hidden maximum or the reserve amount. */
export function publicState(a: Row, aliases: Record<string, string>) {
  const s = toState(a);
  return {
    id: a.id, status: a.status, price: s.price, minNext: minNextBid(s),
    leader: a.leader_id ? aliases[a.leader_id] : null,
    winner: a.winner_id ? aliases[a.winner_id] : null, finalPrice: a.final_price_cents,
    bidCount: a.bid_count, hasReserve: s.reserve !== null, reserveMet: reserveMet(s),
    startsAt: a.starts_at && +new Date(a.starts_at), endsAt: a.ends_at && +new Date(a.ends_at),
    originalEndsAt: a.original_ends_at && +new Date(a.original_ends_at),
  };
}
export async function aliasesOf(c: { query: Client['query'] }, ids: (string | null)[]): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter(Boolean))];
  if (!wanted.length) return {};
  const { rows } = await c.query('SELECT id, alias FROM users WHERE id = ANY($1)', [wanted]);
  return Object.fromEntries(rows.map((r) => [r.id, r.alias]));
}

/**
 * Writes an event and queues its broadcast in the caller's transaction, so the room can
 * only hear about things that committed, in the order they committed.
 * The caller must hold the auction row lock.
 */
export async function emit(c: Client, a: Row, type: string, line: Line | null, data: Row = {}, speaker?: string | null) {
  a.event_seq += 1;
  const aliases = await aliasesOf(c, [a.leader_id, a.winner_id]);
  const state = publicState(a, aliases);
  const text = line && announce(line, a.event_seq, {
    price: a.final_price_cents ?? a.price_cents ?? a.start_price_cents, bidder: speaker ?? state.leader,
  }, a.phrases);
  const payload = { ...data, state };
  await c.query('UPDATE auctions SET event_seq = $2 WHERE id = $1', [a.id, a.event_seq]);
  await c.query('INSERT INTO events (auction_id, seq, type, payload, announcement) VALUES ($1,$2,$3,$4,$5)',
    [a.id, a.event_seq, type, payload, text]);
  await c.query(`SELECT pg_notify('auction_events', $1)`,
    [JSON.stringify({ auctionId: a.id, seq: a.event_seq, type, text, ...payload })]);
  return a.event_seq;
}
export const enqueue = (c: { query: Client['query'] }, kind: string, key: string, payload: Row, delaySeconds = 0) =>
  c.query(`INSERT INTO jobs (kind, dedupe_key, payload, run_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4))
           ON CONFLICT (dedupe_key) DO NOTHING`, [kind, `${kind}:${key}`, payload, delaySeconds]);

export type BidInput = { auctionId: string; bidderId: string; clientBidId: string; kind: Kind; amount: number };

export async function placeBid(b: BidInput): Promise<Row> {
  return tx(async (c) => {
    // This lock is the whole ordering story: bids on one auction queue here,
    // whichever server instance they arrived at.
    const a = (await c.query('SELECT * FROM auctions WHERE id = $1 FOR UPDATE', [b.auctionId])).rows[0];
    if (!a) return { httpStatus: 404, accepted: false, reason: 'not_found' };

    // Read after the lock is held: one clock (Postgres) and the newest account status.
    const { rows: [ctx] } = await c.query(
      `SELECT clock_timestamp() AS now, u.status, u.role, u.alias, u.payment_method,
              r.response AS prior, r.amount_cents AS prior_amount, r.kind AS prior_kind
         FROM users u LEFT JOIN bid_requests r
           ON r.auction_id = $1 AND r.bidder_id = u.id AND r.client_bid_id = $3
        WHERE u.id = $2`, [b.auctionId, b.bidderId, b.clientBidId]);
    if (!ctx) return { httpStatus: 401, accepted: false, reason: 'unknown_user' };
    if (ctx.prior) {
      if (ctx.prior_amount !== b.amount || ctx.prior_kind !== b.kind)
        return { httpStatus: 409, accepted: false, reason: 'bid_id_reused' };
      return { ...ctx.prior, duplicate: true };
    }

    const now: Date = ctx.now;
    const state = toState(a);
    let reason: string | null = null;
    let result: ReturnType<typeof resolve> | null = null;
    if (a.status !== 'live' || now >= a.ends_at) reason = a.status === 'scheduled' ? 'not_started' : 'auction_ended';
    else if (ctx.status !== 'active') reason = 'suspended';
    else if (a.seller_id === b.bidderId) reason = 'own_item';
    else if (ctx.role !== 'bidder') reason = 'not_a_bidder';
    else if (config.requireCard && !ctx.payment_method) reason = 'no_card';
    else {
      result = resolve(state, b);
      if (!result.ok) reason = result.reason;
    }

    a.request_seq += 1;
    const accepted = !!result?.ok;
    let extended = false;
    if (result?.ok) {
      a.price_cents = result.state.price;
      a.leader_id = result.state.leaderId;
      a.leader_max_cents = result.state.leaderMax;
      a.bid_count += result.visible.length;
      // A leader quietly raising their own ceiling is not competition, so it buys no time.
      if (result.visible.length) {
        a.going_stage = 0;
        const end = extendedEnd(+now, +a.ends_at, +a.original_ends_at, a.snipe_window_s, a.snipe_cap_s);
        if (end) { a.ends_at = new Date(end); extended = true; }
      }
    }
    const response = {
      accepted, reason, seq: a.request_seq, leading: a.leader_id === b.bidderId,
      price: a.price_cents, minNext: minNextBid(toState(a)), endsAt: +a.ends_at,
    };
    const { rows: [req] } = await c.query(
      `INSERT INTO bid_requests (auction_id, seq, bidder_id, client_bid_id, kind, amount_cents, accepted, reason, response, instance, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [a.id, a.request_seq, b.bidderId, b.clientBidId, b.kind, b.amount, accepted, reason, response, config.instance, now]);
    await c.query(
      `UPDATE auctions SET request_seq=$2, price_cents=$3, leader_id=$4, leader_max_cents=$5, bid_count=$6, ends_at=$7, going_stage=$8 WHERE id=$1`,
      [a.id, a.request_seq, a.price_cents, a.leader_id, a.leader_max_cents, a.bid_count, a.ends_at, a.going_stage]);
    if (result?.ok && result.visible.length) {
      const shown = await insertVisible(c, a.id, req.id, now, result.visible);
      await emit(c, a, 'bid', extended ? 'extended' : result.leaderChanged ? 'high_bid' : 'held', { bids: shown, extended });
    }
    return response;
  });
}

async function insertVisible(c: Client, auctionId: string, requestId: string, at: Date, visible: VisibleBid[]) {
  const aliases = await aliasesOf(c, visible.map((v) => v.bidderId));
  const out = [];
  for (const v of visible) {
    const { rows: [r] } = await c.query(
      `INSERT INTO bids (auction_id, request_id, bidder_id, amount_cents, auto, placed_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [auctionId, requestId, v.bidderId, v.amount, v.auto, at]);
    out.push({ id: r.id, bidder: aliases[v.bidderId], amount: v.amount, auto: v.auto, at: +at });
  }
  return out;
}
export const bidHistory = async (c: { query: Client['query'] }, auctionId: string, limit = 50) =>
  (await c.query(
    `SELECT b.id, u.alias AS bidder, b.amount_cents AS amount, b.auto, (extract(epoch FROM b.placed_at)*1000)::float8 AS at
       FROM bids b JOIN users u ON u.id = b.bidder_id
      WHERE b.auction_id = $1 AND NOT b.voided ORDER BY b.id DESC LIMIT $2`, [auctionId, limit])).rows;

/** Rebuilds a live auction from its ledger, leaving out cancelled bids. Caller holds the lock. */
async function replay(c: Client, a: Row) {
  const { rows } = await c.query(
    `SELECT * FROM bid_requests WHERE auction_id = $1 AND accepted AND cancelled_at IS NULL ORDER BY seq`, [a.id]);
  await c.query('UPDATE bids SET voided = true WHERE auction_id = $1 AND NOT voided', [a.id]);
  let s: State = { startPrice: a.start_price_cents, reserve: a.reserve_cents, price: null, leaderId: null, leaderMax: null };
  let count = 0;
  for (const r of rows) {
    const res = resolve(s, { bidderId: r.bidder_id, kind: r.kind, amount: r.amount_cents }, true);
    if (!res.ok) continue;
    s = res.state;
    count += res.visible.length;
    await insertVisible(c, a.id, r.id, r.received_at, res.visible);
  }
  Object.assign(a, { price_cents: s.price, leader_id: s.leaderId, leader_max_cents: s.leaderMax, bid_count: count, going_stage: 0 });
  await c.query(`UPDATE auctions SET price_cents=$2, leader_id=$3, leader_max_cents=$4, bid_count=$5, going_stage=0 WHERE id=$1`,
    [a.id, s.price, s.leaderId, s.leaderMax, count]);
}

export async function cancelBids(auctionId: string, where: { requestId?: string; bidderId?: string }, reason: string): Promise<string> {
  return tx(async (c) => {
    const a = (await c.query('SELECT * FROM auctions WHERE id = $1 FOR UPDATE', [auctionId])).rows[0];
    if (!a) return 'not_found';
    if (a.status !== 'live') return 'auction_not_live';
    const { rowCount } = await c.query(
      `UPDATE bid_requests SET cancelled_at = now(), cancelled_reason = $4
        WHERE auction_id = $1 AND accepted AND cancelled_at IS NULL
          AND ($2::uuid IS NULL OR id = $2) AND ($3::uuid IS NULL OR bidder_id = $3)`,
      [auctionId, where.requestId ?? null, where.bidderId ?? null, reason]);
    if (!rowCount) return 'nothing_to_cancel';
    await replay(c, a);
    await emit(c, a, 'bid_cancelled', a.price_cents === null ? 'reopened' : 'bid_cancelled');
    return 'cancelled';
  });
}
export async function cancelAuction(auctionId: string): Promise<boolean> {
  return tx(async (c) => {
    const a = (await c.query(`SELECT * FROM auctions WHERE id = $1 AND status IN ('draft','scheduled','live') FOR UPDATE`, [auctionId])).rows[0];
    if (!a) return false;
    a.status = 'cancelled';
    await c.query(`UPDATE auctions SET status = 'cancelled', closed_at = now() WHERE id = $1`, [a.id]);
    await emit(c, a, 'cancelled', 'cancelled');
    return true;
  });
}
