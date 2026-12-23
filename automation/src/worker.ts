/**
 * Post-auction automation. Jobs are written to Postgres in the same transaction as the thing
 * that caused them, so a crash can delay a job but never lose it.
 * Each handler runs in one transaction; a failure rolls back and retries with backoff.
 */
import nodemailer from 'nodemailer';
import pg from 'pg';
import Stripe from 'stripe';
import * as mail from './templates.ts';

const env = process.env;
pg.types.setTypeParser(20, Number);
const pool = new pg.Pool({ connectionString: env.DATABASE_URL || 'postgres://auction:auction@localhost:5432/auction', max: 4 });
pool.on('error', (e) => console.error('db:', e.message));
const stripe = env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null;
if (env.STRIPE_SECRET_KEY && !env.STRIPE_SECRET_KEY.startsWith('sk_test_')) throw new Error('Only Stripe test-mode keys are allowed.');
const smtp = nodemailer.createTransport({ host: env.SMTP_HOST || 'localhost', port: Number(env.SMTP_PORT || 1025), secure: false });
const APP = env.APP_URL || 'http://localhost:8080';
const OFFER_SECONDS = Number(env.OFFER_SECONDS || 600);
const FEE = Number(env.PLATFORM_FEE_PERCENT || 10) / 100;
const MAX_ATTEMPTS = 8;
const N8N = env.N8N_WEBHOOK_URL || ''; // optional: also tell an n8n workflow what happened

type C = pg.PoolClient;
type Row = Record<string, any>;
const row = async (c: C, sql: string, p: unknown[] = []): Promise<Row | undefined> => (await c.query(sql, p)).rows[0];
const enqueue = (c: C, kind: string, key: string, payload: Row, delay = 0) =>
  c.query(`INSERT INTO jobs (kind, dedupe_key, payload, run_at) VALUES ($1,$2,$3, now() + make_interval(secs => $4)) ON CONFLICT (dedupe_key) DO NOTHING`,
    [kind, `${kind}:${key}`, payload, delay]);

/** Queued like any other job, so an n8n outage delays staff alerts but never loses them or slows a sale. */
const tellOps = async (c: C, type: string, id: string, facts: Row) => { if (N8N) await enqueue(c, 'ops_event', `${type}:${id}`, { type, ...facts }); };

async function notify(c: C, user: Row, key: string, m: mail.Mail) {
  const added = await c.query(`INSERT INTO notifications (user_id, subject, body, dedupe_key) VALUES ($1,$2,$3,$4) ON CONFLICT (dedupe_key) DO NOTHING`,
    [user.id, m.subject, m.text, key]);
  if (!added.rowCount || user.is_bot) return;
  await smtp.sendMail({ from: '"Paddle auctions" <house@paddle.test>', to: user.email, subject: m.subject, text: m.text, html: m.html, attachments: m.attachments });
}
const orderFacts = (c: C, id: string) => row(c,
  `SELECT o.*, a.title, a.seller_id, row_to_json(b) AS buyer, row_to_json(s) AS seller
     FROM orders o JOIN auctions a ON a.id=o.auction_id JOIN users b ON b.id=o.buyer_id JOIN users s ON s.id=a.seller_id WHERE o.id=$1`, [id]);

async function charge(o: Row): Promise<{ ok: true; ref: string } | { ok: false; why: string }> {
  const b = o.buyer;
  if (!b.payment_method) return { ok: false, why: 'No saved card.' };
  if (b.payment_provider === 'simulated')
    return b.payment_method === 'sim_ok' ? { ok: true, ref: `sim_${o.id.slice(0, 8)}` } : { ok: false, why: 'Your card was declined.' };
  if (!stripe) throw new Error('Stripe card saved but STRIPE_SECRET_KEY is not set');
  try {
    // The idempotency key means a retry after a crash returns the first result instead of charging twice.
    const pi = await stripe.paymentIntents.create(
      { amount: o.amount_cents, currency: 'usd', customer: b.payment_customer, payment_method: b.payment_method, off_session: true, confirm: true,
        description: o.title, metadata: { orderId: o.id } }, { idempotencyKey: `order-${o.id}` });
    return pi.status === 'succeeded' ? { ok: true, ref: pi.id } : { ok: false, why: `Payment needs another step (${pi.status}).` };
  } catch (e: any) {
    if (e?.type === 'StripeCardError' || e?.rawType === 'card_error') return { ok: false, why: e.message };
    throw e; // network or Stripe outage: retry later, do not punish the buyer
  }
}

const handlers: Record<string, (c: C, p: Row) => Promise<void>> = {
  async notify_winner(c, p) {
    const o = (await orderFacts(c, p.orderId))!;
    await notify(c, o.buyer, `won:${o.id}`, mail.won(o, APP));
    await tellOps(c, 'sold', o.id, { title: o.title, amount: mail.money(o.amount_cents) });
  },
  async charge_order(c, p) {
    const locked = await row(c, `SELECT id FROM orders WHERE id=$1 AND status='charging' FOR UPDATE`, [p.orderId]);
    if (!locked) return;
    const o = (await orderFacts(c, p.orderId))!;
    const r = await charge(o);
    if (r.ok) {
      await c.query(`UPDATE orders SET status='paid', payment_ref=$2, paid_at=now() WHERE id=$1`, [o.id, r.ref]);
      await enqueue(c, 'send_invoice', o.id, { orderId: o.id });
      await enqueue(c, 'seller_payout', o.id, { orderId: o.id });
      await tellOps(c, 'paid', o.id, { title: o.title, amount: mail.money(o.amount_cents) });
    } else {
      await c.query(`UPDATE orders SET status='failed', failure_reason=$2 WHERE id=$1`, [o.id, r.why]);
      await enqueue(c, 'payment_failed', o.id, { orderId: o.id });
      await tellOps(c, 'payment_failed', o.id, { title: o.title, amount: mail.money(o.amount_cents), reason: r.why });
      await enqueue(c, 'offer_next', o.id, { auctionId: o.auction_id });
    }
  },
  async payment_failed(c, p) {
    const o = (await orderFacts(c, p.orderId))!;
    await notify(c, o.buyer, `failed:${o.id}`, mail.paymentFailed(o));
  },
  async send_invoice(c, p) {
    const o = (await orderFacts(c, p.orderId))!;
    await notify(c, o.buyer, `invoice:${o.id}`, mail.invoice(o));
  },
  async seller_payout(c, p) {
    const o = (await orderFacts(c, p.orderId))!;
    await notify(c, o.seller, `payout:${o.id}`, mail.payout(o, FEE));
  },
  /** Offers the item to the next-highest bidder, at the most they had bid. */
  async offer_next(c, p) {
    const a = (await row(c, 'SELECT * FROM auctions WHERE id=$1 FOR UPDATE', [p.auctionId]))!;
    if (await row(c, `SELECT 1 FROM orders WHERE auction_id=$1 AND status IN ('charging','offered','paid')`, [a.id])) return;
    const next = await row(c,
      `SELECT r.bidder_id, max(r.amount_cents) AS amount, min(r.seq) AS first FROM bid_requests r JOIN users u ON u.id=r.bidder_id
        WHERE r.auction_id=$1 AND r.accepted AND r.cancelled_at IS NULL AND u.status='active'
          AND r.bidder_id NOT IN (SELECT buyer_id FROM orders WHERE auction_id=$1)
        GROUP BY r.bidder_id HAVING max(r.amount_cents) >= coalesce($2::bigint, 0) ORDER BY amount DESC, first LIMIT 1`, [a.id, a.reserve_cents]);
    if (!next) {
      await c.query(`UPDATE auctions SET status='unsold', winner_id=NULL, final_price_cents=NULL WHERE id=$1`, [a.id]);
      await enqueue(c, 'suggest_relist', a.id, { auctionId: a.id });
      return;
    }
    // Nobody is asked to pay more than the price the item actually sold for.
    const amount = Math.min(next.amount, a.final_price_cents);
    const o = (await row(c,
      `INSERT INTO orders (auction_id, buyer_id, amount_cents, rank, status, offer_expires_at)
       VALUES ($1,$2,$3,(SELECT max(rank)+1 FROM orders WHERE auction_id=$1),'offered', now() + make_interval(secs => $4)) RETURNING id`,
      [a.id, next.bidder_id, amount, OFFER_SECONDS]))!;
    await enqueue(c, 'send_offer', o.id, { orderId: o.id });
    await enqueue(c, 'expire_offer', o.id, { orderId: o.id }, OFFER_SECONDS);
  },
  async send_offer(c, p) {
    const o = (await orderFacts(c, p.orderId))!;
    await notify(c, o.buyer, `offer:${o.id}`, mail.offer(o, APP));
    await tellOps(c, 'offered', o.id, { title: o.title, amount: mail.money(o.amount_cents) });
  },
  async expire_offer(c, p) {
    const o = await row(c, `UPDATE orders SET status='expired' WHERE id=$1 AND status='offered' RETURNING *`, [p.orderId]);
    if (o) await enqueue(c, 'offer_next', o.id, { auctionId: o.auction_id });
  },
  async ops_event(_c, p) {
    const r = await fetch(N8N, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p), signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`n8n answered ${r.status}`);
  },
  async suggest_relist(c, p) {
    const a = (await row(c, `SELECT a.*, row_to_json(s) AS seller FROM auctions a JOIN users s ON s.id=a.seller_id WHERE a.id=$1`, [p.auctionId]))!;
    const top = (await row(c, `SELECT count(DISTINCT bidder_id)::int AS people FROM bid_requests WHERE auction_id=$1 AND accepted AND cancelled_at IS NULL`, [a.id]))!;
    const round = (x: number) => Math.max(100, Math.round(x / 500) * 500);
    // Uses the visible price only: a seller must never learn someone's hidden maximum.
    let start: number, reserve: number | null, reason: string;
    if (!top.people) {
      start = round(a.start_price_cents * 0.7); reserve = a.reserve_cents === null ? null : Math.max(start, round(a.reserve_cents * 0.85));
      reason = 'Nobody bid, so the starting price was probably too high.';
    } else if (a.reserve_cents !== null && a.price_cents < a.reserve_cents) {
      start = round(a.start_price_cents * 0.85); reserve = Math.max(start, round((a.price_cents + a.reserve_cents) / 2 * 0.95));
      reason = `Bidding from ${top.people} ${top.people === 1 ? 'person' : 'people'} reached ${mail.money(a.price_cents)}, below your reserve.`;
    } else {
      start = a.start_price_cents; reserve = a.reserve_cents;
      reason = 'There was demand, but no payment went through. The same prices should work again.';
    }
    await c.query('UPDATE auctions SET relist_suggestion=$2 WHERE id=$1', [a.id, { startCents: start, reserveCents: reserve, reason }]);
    await notify(c, a.seller, `relist:${a.id}`, mail.relist(a, start, reserve, reason, APP));
    await tellOps(c, 'unsold', a.id, { title: a.title, reason });
  },
};

async function runOne(): Promise<boolean> {
  const c = await pool.connect();
  let job: Row | undefined;
  try {
    await c.query('BEGIN');
    job = await row(c, `SELECT * FROM jobs WHERE status='queued' AND run_at <= now() ORDER BY run_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
    if (!job) { await c.query('COMMIT'); return false; }
    const run = handlers[job.kind];
    if (!run) throw new Error(`no handler for ${job.kind}`);
    await run(c, job.payload);
    await c.query(`UPDATE jobs SET status='done', done_at=now(), attempts=attempts+1 WHERE id=$1`, [job.id]);
    await c.query('COMMIT');
    console.log(`done ${job.kind} ${JSON.stringify(job.payload)}`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    if (!job) throw e;
    console.error(`${job.kind} failed (attempt ${job.attempts + 1}):`, (e as Error).message);
    await pool.query(
      `UPDATE jobs SET attempts=attempts+1, last_error=$2, status=CASE WHEN attempts+1 >= $3 THEN 'dead' ELSE 'queued' END,
              run_at=now() + make_interval(secs => least(300, 2 * power(2, attempts))) WHERE id=$1`, [job.id, (e as Error).message, MAX_ATTEMPTS]);
  } finally { c.release(); }
  return true;
}
let stop = false;
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { stop = true; setTimeout(() => process.exit(0), 5000).unref(); });
console.log(`automation worker started (payments: ${stripe ? 'Stripe test mode' : 'simulated'})`);
while (!stop) {
  let busy = false;
  try { busy = await runOne(); } catch (e) { console.error('worker:', (e as Error).message); await new Promise((r) => setTimeout(r, 2000)); }
  if (!busy) await new Promise((r) => setTimeout(r, 500));
}
await pool.end();
process.exit(0);
