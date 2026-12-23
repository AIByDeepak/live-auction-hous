import { q, tx } from './db.ts';
import { detect } from './fraud.ts';

/** Scans the last 90 days. An advisory lock means only one instance scans at a time. */
export async function scanForFraud(): Promise<number | null> {
  return tx(async (c) => {
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_xact_lock(7001) AS got');
    if (!l.got) return null;
    const recent = `a.starts_at > now() - interval '90 days' AND a.status IN ('live','sold','unsold')`;
    const auctions = (await c.query(
      `SELECT a.id, a.seller_id AS "sellerId", (extract(epoch FROM a.starts_at)*1000)::float8 AS "startsAt",
              (extract(epoch FROM a.ends_at)*1000)::float8 AS "endsAt", a.winner_id AS "winnerId" FROM auctions a WHERE ${recent}`)).rows;
    const bids = (await c.query(
      `SELECT b.auction_id AS "auctionId", b.bidder_id AS "bidderId", b.amount_cents AS amount, b.auto,
              (extract(epoch FROM b.placed_at)*1000)::float8 AS at
         FROM bids b JOIN auctions a ON a.id = b.auction_id WHERE NOT b.voided AND ${recent}`)).rows;
    const users = (await c.query(
      `SELECT id, device_id AS "deviceId", ip_hash AS "ipHash", (extract(epoch FROM created_at)*1000)::float8 AS "createdAt" FROM users`)).rows;
    const alerts = detect(users as any, auctions as any, bids as any);
    for (const x of alerts)
      await c.query(
        `INSERT INTO fraud_alerts (seller_id, bidder_id, score, signals, explanation, auction_ids) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (seller_id, bidder_id) DO UPDATE SET score = EXCLUDED.score, signals = EXCLUDED.signals,
           explanation = EXCLUDED.explanation, auction_ids = EXCLUDED.auction_ids, updated_at = now(),
           -- a dismissed alert comes back only if the evidence got clearly stronger
           status = CASE WHEN fraud_alerts.status = 'dismissed' AND EXCLUDED.score > fraud_alerts.score + 0.15 THEN 'open' ELSE fraud_alerts.status END
         WHERE fraud_alerts.status <> 'dismissed' OR EXCLUDED.score > fraud_alerts.score + 0.15`,
        [x.sellerId, x.bidderId, x.score, JSON.stringify(x.signals), x.explanation, x.auctionIds]);
    return alerts.length;
  });
}
export const listAlerts = () => q(
  `SELECT f.*, s.name AS seller_name, b.name AS bidder_name, b.alias AS bidder_alias, b.status AS bidder_status, s.status AS seller_status,
          (SELECT jsonb_agg(jsonb_build_object('id', a.id, 'title', a.title, 'status', a.status) ORDER BY a.starts_at DESC)
             FROM auctions a WHERE a.id = ANY(f.auction_ids)) AS auctions
     FROM fraud_alerts f JOIN users s ON s.id = f.seller_id JOIN users b ON b.id = f.bidder_id
    ORDER BY (f.status = 'open') DESC, f.score DESC LIMIT 100`);
