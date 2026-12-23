import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Fastify, { type FastifyRequest } from 'fastify';
import Stripe from 'stripe';
import { CATEGORIES, CONDITIONS, activeProvider, draftListing, writePhrases } from './ai.ts';
import { checkPassword, hashPassword, issueToken, makeAlias, readToken } from './auth.ts';
import { MAX_CENTS, aliasesOf, bidHistory, cancelAuction, cancelBids, enqueue, placeBid, publicState } from './bidding.ts';
import { config } from './config.ts';
import { one, pool, q, tx, type Row } from './db.ts';
import { INCREMENTS } from './engine.ts';
import { listAlerts, scanForFraud } from './fraud-scan.ts';
import { suggestPrice } from './pricing.ts';
import { serverNow, startRealtime } from './realtime.ts';
import { startScheduler } from './scheduler.ts';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' }, trustProxy: true, bodyLimit: 1_000_000 });
const stripe = config.stripeKey ? new Stripe(config.stripeKey) : null;

class Oops extends Error {
  statusCode: number;
  constructor(status: number, message: string) { super(message); this.statusCode = status; }
}
app.setErrorHandler((e: any, _req, reply) => {
  const status = e.statusCode && e.statusCode < 500 ? e.statusCode : e.code === '22P02' ? 400 : 500;
  if (status === 500) console.error(e);
  reply.code(status).send({ error: status === 500 ? 'Something went wrong on the server.' : e.code === '22P02' ? 'Invalid id.' : e.message });
});
app.addHook('onSend', async (_r, reply) => { reply.header('x-instance', config.instance); });
app.addContentTypeParser(['image/jpeg', 'image/png', 'image/webp'], { parseAs: 'buffer', bodyLimit: 5_000_000 }, (_r, b, done) => done(null, b));

async function user(req: FastifyRequest, ...roles: string[]): Promise<Row> {
  const id = readToken(req.headers.authorization?.replace(/^Bearer /, ''));
  const u = id && (await one('SELECT * FROM users WHERE id = $1', [id]));
  if (!u) throw new Oops(401, 'Please sign in.');
  if (u.status !== 'active' && req.method !== 'GET') throw new Oops(403, 'This account is suspended.');
  if (roles.length && !roles.includes(u.role)) throw new Oops(403, `This needs a ${roles.join(' or ')} account.`);
  return u;
}
const body = (req: FastifyRequest) => (req.body ?? {}) as Row;
const param = (req: FastifyRequest, k = 'id') => (req.params as Row)[k] as string;
const text = (v: unknown, name: string, max: number, required = true): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Oops(400, `${name} is required.`);
  if (s.length > max) throw new Oops(400, `${name} must be under ${max} characters.`);
  return s;
};
const whole = (v: unknown, name: string, min: number, max: number): number => {
  if (!Number.isSafeInteger(v) || (v as number) < min || (v as number) > max) throw new Oops(400, `${name} must be a whole number from ${min} to ${max}.`);
  return v as number;
};
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const me = (u: Row) => ({ id: u.id, email: u.email, name: u.name, alias: u.alias, role: u.role, status: u.status, card: u.card_label });

// ---- Accounts -------------------------------------------------------------
app.get('/api/health', async () => { await q('SELECT 1'); return { ok: true, instance: config.instance }; });
app.get('/api/config', async () => ({
  ai: activeProvider(), payments: stripe ? 'stripe-test' : 'simulated', devTools: config.devTools, requireCard: config.requireCard,
  categories: CATEGORIES, conditions: CONDITIONS, increments: INCREMENTS, defaultSeconds: config.auctionDefaultSeconds,
  snipeWindowSeconds: config.snipeWindowSeconds, snipeCapSeconds: config.snipeCapSeconds,
}));
app.post('/api/auth/register', async (req) => {
  const b = body(req);
  const email = text(b.email, 'Email', 200).toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Oops(400, 'Enter a valid email address.');
  if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) throw new Oops(400, 'Use a password of at least 8 characters.');
  const role = b.role === 'seller' ? 'seller' : 'bidder';
  const u = await one(
    `INSERT INTO users (email, name, alias, role, password_hash, device_id, ip_hash) VALUES ($1,$2,$3,$4,$5,$6,md5($7)) ON CONFLICT (email) DO NOTHING RETURNING *`,
    [email, text(b.name, 'Name', 80), makeAlias(), role, await hashPassword(b.password), text(b.deviceId, 'Device', 64, false) || null, req.ip]);
  if (!u) throw new Oops(409, 'That email already has an account.');
  return { token: issueToken(u.id), user: me(u) };
});
app.post('/api/auth/login', async (req) => {
  const b = body(req);
  const u = await one('SELECT * FROM users WHERE email = $1', [String(b.email ?? '').toLowerCase()]);
  if (!u || !(await checkPassword(String(b.password ?? ''), u.password_hash))) throw new Oops(401, 'Email or password is wrong.');
  return { token: issueToken(u.id), user: me(u) };
});
app.get('/api/me', async (req) => me(await user(req)));
app.get('/api/me/notifications', async (req) =>
  q('SELECT id, subject, body, created_at FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 30', [(await user(req)).id]));

// ---- Cards ----------------------------------------------------------------
app.post('/api/cards/setup', async (req) => {
  const u = await user(req, 'bidder');
  if (!stripe) return { mode: 'simulated' };
  let customer = u.payment_provider === 'stripe' ? u.payment_customer : null;
  if (!customer) {
    customer = (await stripe.customers.create({ email: u.email, name: u.name, metadata: { userId: u.id } })).id;
    await q(`UPDATE users SET payment_provider='stripe', payment_customer=$2, payment_method=NULL, card_label=NULL WHERE id=$1`, [u.id, customer]);
  }
  const s = await stripe.checkout.sessions.create({
    mode: 'setup', customer, allowed_payment_method_types: ['card'],
    success_url: `${config.appUrl}/account?card_session={CHECKOUT_SESSION_ID}`, cancel_url: `${config.appUrl}/account`,
  });
  return { mode: 'stripe', url: s.url };
});
// Confirmed by reading the session back from Stripe, so no public webhook is needed on a laptop.
app.post('/api/cards/confirm', async (req) => {
  const u = await user(req, 'bidder');
  if (!stripe) throw new Oops(400, 'Stripe is not configured.');
  const s = await stripe.checkout.sessions.retrieve(text(body(req).sessionId, 'Session', 200), { expand: ['setup_intent.payment_method'] });
  const pm = (s.setup_intent as Stripe.SetupIntent | null)?.payment_method as Stripe.PaymentMethod | null;
  if (s.customer !== u.payment_customer || !pm) throw new Oops(400, 'That card was not saved. Please try again.');
  const label = `${pm.card?.brand ?? 'card'} ending ${pm.card?.last4}`;
  await q(`UPDATE users SET payment_method=$2, card_label=$3 WHERE id=$1`, [u.id, pm.id, label]);
  return { card: label };
});
app.post('/api/cards/simulated', async (req) => {
  const u = await user(req, 'bidder');
  if (stripe) throw new Oops(400, 'Stripe test mode is on. Save a Stripe test card instead.');
  const declines = body(req).outcome === 'decline';
  const label = declines ? 'Test card that will be declined' : 'Test card that will be charged';
  await q(`UPDATE users SET payment_provider='simulated', payment_method=$2, card_label=$3 WHERE id=$1`, [u.id, declines ? 'sim_decline' : 'sim_ok', label]);
  return { card: label };
});

// ---- Photos and AI listing help --------------------------------------------
const sniff = (b: Buffer) =>
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
  : b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'image/png'
  : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
app.post('/api/photos', async (req) => {
  const u = await user(req, 'seller');
  const mime = Buffer.isBuffer(req.body) && sniff(req.body);
  if (!mime) throw new Oops(400, 'Upload a JPEG, PNG or WebP photo.');
  return one('INSERT INTO photos (owner_id, mime, data) VALUES ($1,$2,$3) RETURNING id', [u.id, mime, req.body]);
});
app.get('/api/photos/:id', async (req, reply) => {
  const p = await one('SELECT mime, data FROM photos WHERE id = $1', [param(req)]);
  if (!p) throw new Oops(404, 'Photo not found.');
  return reply.type(p.mime).header('cache-control', 'public, max-age=31536000, immutable')
    .header('x-content-type-options', 'nosniff').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'").send(p.data);
});
app.post('/api/ai/draft', async (req) => {
  const u = await user(req, 'seller');
  const ids = body(req).photoIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 4 || !ids.every(isUuid)) throw new Oops(400, 'Add one to four photos first.');
  const photos = await q('SELECT mime, data FROM photos WHERE id = ANY($1) AND owner_id = $2', [ids, u.id]);
  if (photos.length !== ids.length) throw new Oops(400, 'One of those photos could not be found.');
  const r = await draftListing(photos as any, text(body(req).hint, 'Note', 300, false));
  return { ...r, price: await suggestPrice(r.draft.title, r.draft.category, r.draft.condition) };
});
app.post('/api/ai/price', async (req) => {
  await user(req, 'seller');
  const b = body(req);
  return { price: await suggestPrice(text(b.title, 'Title', 90), text(b.category, 'Category', 40), text(b.condition, 'Condition', 40)) };
});

// ---- Auctions ---------------------------------------------------------------
async function snapshot(id: string, forUser?: string) {
  return tx(async (c) => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const a = (await c.query('SELECT a.*, u.name AS seller_name FROM auctions a JOIN users u ON u.id = a.seller_id WHERE a.id = $1', [id])).rows[0];
    if (!a || a.status === 'draft') return null;
    const { rows: says } = await c.query(
      `SELECT seq, type, announcement AS text, (extract(epoch FROM created_at)*1000)::float8 AS at FROM events
        WHERE auction_id = $1 AND announcement IS NOT NULL ORDER BY seq DESC LIMIT 20`, [id]);
    return {
      seq: a.event_seq, title: a.title, description: a.description, category: a.category, condition: a.condition,
      photoIds: a.photo_ids, seller: a.seller_name, startPrice: a.start_price_cents,
      snipeWindowS: a.snipe_window_s, snipeCapS: a.snipe_cap_s,
      state: publicState(a, await aliasesOf(c, [a.leader_id, a.winner_id])),
      bids: await bidHistory(c, id), announcements: says,
      myMax: forUser && a.leader_id === forUser ? a.leader_max_cents : null, serverNow: serverNow(),
    };
  });
}
app.get('/api/auctions', async () => {
  const rows = await q(
    `SELECT a.*, u.name AS seller_name FROM auctions a JOIN users u ON u.id = a.seller_id
      WHERE a.status IN ('live','scheduled') OR (a.status IN ('sold','unsold') AND a.closed_at > now() - interval '1 day')
      ORDER BY CASE a.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
               CASE WHEN a.status IN ('live','scheduled') THEN coalesce(a.ends_at, a.starts_at) END, a.closed_at DESC LIMIT 60`);
  const aliases = await aliasesOf(pool, rows.flatMap((a) => [a.leader_id, a.winner_id]));
  return { serverNow: serverNow(), auctions: rows.map((a) => ({
    title: a.title, category: a.category, photoIds: a.photo_ids, seller: a.seller_name, startPrice: a.start_price_cents, ...publicState(a, aliases) })) };
});
app.get('/api/auctions/:id', async (req) => {
  const s = await snapshot(param(req), readToken(req.headers.authorization?.replace(/^Bearer /, '')) ?? undefined);
  if (!s) throw new Oops(404, 'Auction not found.');
  return s;
});
app.post('/api/auctions/:id/bids', async (req, reply) => {
  const id = readToken(req.headers.authorization?.replace(/^Bearer /, ''));
  if (!id) throw new Oops(401, 'Please sign in.');
  const b = body(req);
  if (!isUuid(param(req)) || !isUuid(b.clientBidId)) throw new Oops(400, 'Invalid bid.');
  if (b.kind !== 'manual' && b.kind !== 'max') throw new Oops(400, 'Bid kind must be manual or max.');
  const r = await placeBid({ auctionId: param(req), bidderId: id, clientBidId: b.clientBidId, kind: b.kind, amount: whole(b.amount, 'Bid (in cents)', 1, MAX_CENTS) });
  reply.code(r.httpStatus ?? 200);
  return r;
});

const listingFields = (b: Row) => {
  const start = whole(b.startPriceCents, 'Starting price (in cents)', 100, MAX_CENTS);
  const reserve = b.reserveCents == null ? null : whole(b.reserveCents, 'Reserve price (in cents)', 100, MAX_CENTS);
  if (reserve !== null && reserve < start) throw new Oops(400, 'The reserve must be at least the starting price.');
  if (!CATEGORIES.includes(b.category)) throw new Oops(400, 'Choose a category.');
  if (!CONDITIONS.includes(b.condition)) throw new Oops(400, 'Choose a condition.');
  if (!Array.isArray(b.photoIds) || b.photoIds.length > 4 || !b.photoIds.every(isUuid)) throw new Oops(400, 'Invalid photos.');
  return [text(b.title, 'Title', 90), text(b.description, 'Description', 2000, false), b.category, b.condition, b.photoIds, start, reserve,
    b.durationS == null ? config.auctionDefaultSeconds : whole(b.durationS, 'Length (seconds)', 15, 604_800),
    b.snipeWindowS == null ? config.snipeWindowSeconds : whole(b.snipeWindowS, 'Late-bid window (seconds)', 0, 600),
    b.snipeCapS == null ? config.snipeCapSeconds : whole(b.snipeCapS, 'Extension cap (seconds)', 0, 3600)];
};
app.post('/api/auctions', async (req) => {
  const u = await user(req, 'seller'), f = listingFields(body(req));
  return one(`INSERT INTO auctions (seller_id, title, description, category, condition, photo_ids, start_price_cents, reserve_cents, duration_s, snipe_window_s, snipe_cap_s, ai_meta)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id, status`, [u.id, ...f, body(req).aiMeta ?? null]);
});
app.put('/api/auctions/:id', async (req) => {
  const u = await user(req, 'seller'), f = listingFields(body(req));
  const r = await one(`UPDATE auctions SET title=$3, description=$4, category=$5, condition=$6, photo_ids=$7, start_price_cents=$8, reserve_cents=$9, duration_s=$10, snipe_window_s=$11, snipe_cap_s=$12
                        WHERE id=$1 AND seller_id=$2 AND status='draft' RETURNING id, status`, [param(req), u.id, ...f]);
  if (!r) throw new Oops(409, 'Only your own drafts can be edited.');
  return r;
});
app.post('/api/auctions/:id/publish', async (req) => {
  const u = await user(req, 'seller');
  const delay = whole(body(req).startsInS ?? 0, 'Start delay (seconds)', 0, 2_592_000);
  const r = await one(
    `UPDATE auctions SET status='scheduled', starts_at = now() + make_interval(secs => $3::int), ends_at = now() + make_interval(secs => $3::int + duration_s)
      WHERE id=$1 AND seller_id=$2 AND status='draft' RETURNING id, status, title, category`, [param(req), u.id, delay]);
  if (!r) throw new Oops(409, 'Only your own drafts can be published.');
  writePhrases(r.title, r.category).then((p) => p && q('UPDATE auctions SET phrases = $2 WHERE id = $1', [r.id, p]))
    .catch((e) => console.error('auctioneer lines skipped:', e.message));
  return { id: r.id, status: r.status };
});
app.post('/api/auctions/:id/cancel', async (req) => {
  const u = await user(req, 'seller', 'admin');
  const a = await one('SELECT seller_id, status FROM auctions WHERE id=$1', [param(req)]);
  if (!a || (u.role !== 'admin' && a.seller_id !== u.id)) throw new Oops(404, 'Auction not found.');
  if (u.role !== 'admin' && a.status === 'live') throw new Oops(409, 'A live auction can only be cancelled by an admin.');
  if (!(await cancelAuction(param(req)))) throw new Oops(409, 'This auction has already finished.');
  return { ok: true };
});
app.get('/api/seller/auctions', async (req) =>
  q(`SELECT a.id, a.title, a.description, a.category, a.condition, a.photo_ids AS "photoIds", a.status, a.start_price_cents AS "startPriceCents", a.reserve_cents AS "reserveCents",
            a.duration_s AS "durationS", a.price_cents AS "priceCents", a.final_price_cents AS "finalPriceCents", a.bid_count AS "bidCount",
            a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.relist_suggestion AS "relist",
            (SELECT o.status FROM orders o WHERE o.auction_id = a.id ORDER BY o.rank DESC LIMIT 1) AS "orderStatus"
       FROM auctions a WHERE a.seller_id = $1 ORDER BY a.created_at DESC LIMIT 100`, [(await user(req, 'seller')).id]));
app.post('/api/seller/auctions/:id/relist', async (req) => {
  const u = await user(req, 'seller');
  const r = await one(
    `INSERT INTO auctions (seller_id, title, description, category, condition, photo_ids, start_price_cents, reserve_cents, duration_s, snipe_window_s, snipe_cap_s)
     SELECT seller_id, title, description, category, condition, photo_ids,
            coalesce((relist_suggestion->>'startCents')::bigint, start_price_cents),
            CASE WHEN relist_suggestion IS NULL THEN reserve_cents ELSE (relist_suggestion->>'reserveCents')::bigint END,
            duration_s, snipe_window_s, snipe_cap_s
       FROM auctions WHERE id=$1 AND seller_id=$2 AND status='unsold' RETURNING id`, [param(req), u.id]);
  if (!r) throw new Oops(409, 'Only unsold items can be relisted.');
  return r;
});

// ---- Orders -------------------------------------------------------------------
app.get('/api/me/orders', async (req) =>
  q(`SELECT o.id, o.auction_id AS "auctionId", a.title, a.photo_ids AS "photoIds", o.amount_cents AS "amountCents", o.rank, o.status,
            o.offer_expires_at AS "offerExpiresAt", o.failure_reason AS "failureReason", o.created_at AS "createdAt"
       FROM orders o JOIN auctions a ON a.id=o.auction_id WHERE o.buyer_id=$1 ORDER BY o.created_at DESC LIMIT 50`, [(await user(req)).id]));
app.post('/api/orders/:id/:answer', async (req) => {
  const u = await user(req, 'bidder');
  const accept = param(req, 'answer') === 'accept';
  if (!accept && param(req, 'answer') !== 'decline') throw new Oops(404, 'Not found.');
  return tx(async (c) => {
    const { rows: [o] } = await c.query(
      `UPDATE orders SET status = $3 WHERE id=$1 AND buyer_id=$2 AND status='offered' AND offer_expires_at > now() RETURNING *`,
      [param(req), u.id, accept ? 'charging' : 'declined']);
    if (!o) throw new Oops(409, 'This offer is no longer open.');
    if (accept) await enqueue(c, 'charge_order', o.id, { orderId: o.id });
    else await enqueue(c, 'offer_next', o.id, { auctionId: o.auction_id });
    return { status: o.status };
  });
});

// ---- Admin --------------------------------------------------------------------
app.get('/api/admin/alerts', async (req) => { await user(req, 'admin'); return listAlerts(); });
app.post('/api/admin/fraud-scan', async (req) => { await user(req, 'admin'); return { alerts: await scanForFraud() }; });
app.post('/api/admin/alerts/:id', async (req) => {
  await user(req, 'admin');
  const status = body(req).status;
  if (!['open', 'dismissed', 'confirmed'].includes(status)) throw new Oops(400, 'Unknown status.');
  return one('UPDATE fraud_alerts SET status=$2, updated_at=now() WHERE id=$1 RETURNING id, status', [param(req), status]);
});
app.get('/api/admin/auctions', async (req) => {
  await user(req, 'admin');
  return q(`SELECT a.id, a.title, a.status, a.price_cents AS "priceCents", a.bid_count AS "bidCount", a.ends_at AS "endsAt", u.name AS seller
              FROM auctions a JOIN users u ON u.id=a.seller_id WHERE a.status <> 'draft' ORDER BY (a.status='live') DESC, a.created_at DESC LIMIT 60`);
});
app.get('/api/admin/auctions/:id/ledger', async (req) => {
  await user(req, 'admin');
  const a = await one('SELECT * FROM auctions WHERE id=$1', [param(req)]);
  if (!a) throw new Oops(404, 'Auction not found.');
  return {
    auction: { id: a.id, title: a.title, status: a.status, startPrice: a.start_price_cents, reserve: a.reserve_cents, price: a.price_cents,
      finalPrice: a.final_price_cents, winnerId: a.winner_id, bidCount: a.bid_count, endsAt: a.ends_at, originalEndsAt: a.original_ends_at, snipeCapS: a.snipe_cap_s },
    requests: await q(`SELECT r.id, r.seq, r.bidder_id AS "bidderId", u.name AS bidder, u.alias, u.status AS "bidderStatus", r.client_bid_id AS "clientBidId", r.kind,
        r.amount_cents AS amount, r.accepted, r.reason, r.instance, r.received_at AS "receivedAt", r.cancelled_at AS "cancelledAt"
        FROM bid_requests r JOIN users u ON u.id=r.bidder_id WHERE r.auction_id=$1 ORDER BY r.seq`, [a.id]),
    events: await q('SELECT seq, type, payload, announcement FROM events WHERE auction_id=$1 ORDER BY seq', [a.id]),
    orders: await q('SELECT buyer_id AS "buyerId", amount_cents AS amount, status, rank FROM orders WHERE auction_id=$1 ORDER BY rank', [a.id]),
  };
});
app.post('/api/admin/auctions/:id/bids/:requestId/cancel', async (req) => {
  const u = await user(req, 'admin');
  const r = await cancelBids(param(req), { requestId: param(req, 'requestId') }, `cancelled by ${u.name}`);
  if (r !== 'cancelled') throw new Oops(409, r === 'auction_not_live' ? 'Bids can only be cancelled while the auction is live.' : 'That bid is already cancelled or was never accepted.');
  return { ok: true };
});
app.get('/api/admin/users', async (req) => {
  await user(req, 'admin');
  return q(`SELECT u.id, u.name, u.email, u.alias, u.role, u.status, (SELECT count(DISTINCT auction_id) FROM bid_requests r WHERE r.bidder_id=u.id AND r.accepted) AS "auctionsBid"
              FROM users u WHERE NOT u.is_bot AND u.role <> 'admin' ORDER BY (u.status='suspended') DESC, u.role DESC, u.name LIMIT 200`);
});
app.post('/api/admin/users/:id/:action', async (req) => {
  await user(req, 'admin');
  const suspend = param(req, 'action') === 'suspend';
  if (!suspend && param(req, 'action') !== 'reinstate') throw new Oops(404, 'Not found.');
  // The status commits first. Any bid that gets a lock afterwards sees it; any that got in before is cancelled below.
  const u = await one(`UPDATE users SET status=$2 WHERE id=$1 AND role <> 'admin' RETURNING id, role`, [param(req), suspend ? 'suspended' : 'active']);
  if (!u) throw new Oops(404, 'Account not found.');
  let bidsCancelledIn = 0, auctionsCancelled = 0, offersMoved = 0;
  if (suspend) {
    for (const r of await q(`SELECT DISTINCT r.auction_id FROM bid_requests r JOIN auctions a ON a.id=r.auction_id WHERE r.bidder_id=$1 AND r.accepted AND a.status='live'`, [u.id]))
      if ((await cancelBids(r.auction_id, { bidderId: u.id }, 'account suspended')) === 'cancelled') bidsCancelledIn++;
    for (const a of await q(`SELECT id FROM auctions WHERE seller_id=$1 AND status IN ('scheduled','live')`, [u.id]))
      if (await cancelAuction(a.id)) auctionsCancelled++;
    await tx(async (c) => {
      const { rows } = await c.query(`UPDATE orders SET status='cancelled' WHERE buyer_id=$1 AND status IN ('offered','charging') RETURNING id, auction_id`, [u.id]);
      for (const o of rows) await enqueue(c, 'offer_next', o.id, { auctionId: o.auction_id });
      offersMoved = rows.length;
    });
  }
  return { status: suspend ? 'suspended' : 'active', bidsCancelledIn, auctionsCancelled, offersMoved };
});

// ---- Developer tools (load test and bots); switched off with DEV_TOOLS=false ----
if (config.devTools) {
  app.post('/api/dev/bots', async (req) => {
    const n = whole(body(req).count, 'Count', 1, 1000), tag = randomUUID().slice(0, 8);
    const rows = await q(
      `INSERT INTO users (email, name, alias, role, password_hash, is_bot, device_id, ip_hash, payment_provider, payment_method, card_label)
       SELECT 'bot-'||$2||'-'||i||'@bots.test', 'Bot '||i, 'Bot '||$2||'-'||i, 'bidder', '', true, 'bot-'||$2||'-'||i, md5($2||i), 'simulated', 'sim_ok', 'Bot test card'
         FROM generate_series(1,$1::int) i RETURNING id, alias`, [n, tag]);
    return { bots: rows.map((r) => ({ id: r.id, alias: r.alias, token: issueToken(r.id, 1) })) };
  });
  app.post('/api/dev/auction', async (req) => {
    const b = body(req);
    const item = b.fromCatalog
      ? await one(`SELECT s.title, s.category, s.price_cents, (SELECT p.id FROM photos p JOIN auctions a ON p.id = a.photo_ids[1] WHERE a.category = s.category AND p.mime = 'image/svg+xml' LIMIT 1) AS photo FROM sold_items s WHERE s.condition = 'Good' ORDER BY random() LIMIT 1`)
      : undefined;
    if (item) { b.title = item.title; b.startPriceCents = Math.max(500, Math.round(item.price_cents * 0.4 / 500) * 500); }
    return one(
      `INSERT INTO auctions (seller_id, title, category, photo_ids, start_price_cents, reserve_cents, duration_s, snipe_window_s, snipe_cap_s, status, starts_at, ends_at)
       SELECT id, $1, $8, $9::uuid[], $2, $3, $4::int, $5, $6, 'scheduled', now() + make_interval(secs => $7::int), now() + make_interval(secs => $7::int + $4::int) FROM users WHERE email='seller@demo.test' RETURNING id`,
      [text(b.title, 'Title', 90), whole(b.startPriceCents, 'Start', 100, MAX_CENTS), b.reserveCents ?? null, whole(b.durationS, 'Length', 5, 86400),
        whole(b.snipeWindowS ?? config.snipeWindowSeconds, 'Window', 0, 600), whole(b.snipeCapS ?? config.snipeCapSeconds, 'Cap', 0, 3600), whole(b.startsInS ?? 0, 'Delay', 0, 3600),
        item?.category ?? 'Other', item?.photo ? [item.photo] : []]);
  });
}

// ---- Start ----------------------------------------------------------------------
async function migrate() {
  const sql = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  for (let i = 0; ; i++) {
    try {
      // Both instances start together; the lock lets one create the tables while the other waits.
      await tx(async (c) => { await c.query('SELECT pg_advisory_xact_lock(7000)'); await c.query(sql); });
      return;
    } catch (e: any) {
      if (i >= 30 || !['ECONNREFUSED', 'ENOTFOUND', '57P03', 'EAI_AGAIN'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
await migrate();
if ((process.env.SEED_ON_START ?? 'true') === 'true') await (await import('./seed.ts')).seedIfEmpty();
await app.ready();
await startRealtime(app.server, async (id) => snapshot(id));
await app.listen({ port: config.port, host: '0.0.0.0' });
const stopScheduler = startScheduler();
const fraudTimer = setInterval(() => scanForFraud().catch((e) => console.error('fraud scan:', e.message)), 15_000);
scanForFraud().catch(() => {});
console.log(`${config.instance} listening on ${config.port} (AI: ${activeProvider()}, payments: ${stripe ? 'Stripe test mode' : 'simulated'})`);
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, async () => {
  stopScheduler(); clearInterval(fraudTimer);
  setTimeout(() => process.exit(0), 3000).unref();
  await app.close(); await pool.end(); process.exit(0);
});
