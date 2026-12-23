/** Checks every announcement ever made against the bids that were recorded. */
import { pool, q } from '../src/db.ts';
const rows = await q(`SELECT e.*, a.start_price_cents FROM events e JOIN auctions a ON a.id=e.auction_id WHERE e.announcement IS NOT NULL ORDER BY e.auction_id, e.seq`);
const real = new Set((await q('SELECT auction_id, amount_cents FROM bids')).map((b) => `${b.auction_id}|${b.amount_cents}`));
const aliases = await q('SELECT alias FROM users');
let wrongPrice = 0, noSuchBid = 0, wrongName = 0;
for (const e of rows) {
  const s = e.payload.state, truth = s.finalPrice ?? s.price ?? e.start_price_cents;
  for (const m of e.announcement.match(/\$[\d,.]*\d/g) ?? []) {
    const cents = Math.round(Number(m.replace(/[$,]/g, '')) * 100);
    if (cents !== truth) wrongPrice++;
    if (s.price !== null && !real.has(`${e.auction_id}|${cents}`)) noSuchBid++;
  }
  if (e.type === 'bid') { const named = aliases.find((a) => e.announcement.includes(a.alias)); if (named && !e.announcement.includes(s.leader)) wrongName++; }
}
console.log(`${rows.length} announcements checked\nWrong price: ${wrongPrice}\nPrice with no matching bid: ${noSuchBid}\nWrong bidder: ${wrongName}`);
await pool.end();
process.exit(wrongPrice + noSuchBid + wrongName ? 1 : 0);
