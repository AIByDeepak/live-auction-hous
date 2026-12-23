/**
 * 200 simulated bidders on one auction through the load balancer, then an independent check.
 *   npm run loadtest -- --bidders 200 --duration 60
 * The check compares what the bots remember sending with what the server recorded, and works out
 * the winner and price with its own logic (reference() below), not the server's bid engine.
 */
import { parseArgs } from 'node:util';
import { INCREMENTS } from '../src/engine.ts';
import { adminToken, api, must, sendBid, sleep, usd, Watcher, type Sent } from './client.ts';

const { values: o } = parseArgs({ options: {
  bidders: { type: 'string', default: '200' }, duration: { type: 'string', default: '60' }, start: { type: 'string', default: '1000' },
  max: { type: 'string', default: '2000000' }, think: { type: 'string', default: '1500' } } });
const N = Number(o.bidders), START = Number(o.start), TOP = Number(o.max), THINK = Number(o.think);

const { bots } = await must('POST', '/api/dev/bots', { count: N });
const { id } = await must('POST', '/api/dev/auction', { title: `Load test, ${N} bidders`, startPriceCents: START, durationS: Number(o.duration), snipeWindowS: 5, snipeCapS: 15, startsInS: 4 });
const admin = await adminToken();
console.log(`Auction ${id}\n${N} bidders, ${o.duration}s plus late-bid extensions`);

const watchers: Watcher[] = bots.map(() => new Watcher(id));
while (!watchers.every((w) => w.state)) await sleep(100);
const sent: Sent[] = [];
let duplicates = 0, duplicateMismatch = 0;

await Promise.all(bots.map(async (bot: any, i: number) => {
  const w = watchers[i], worth = Math.round(START + (0.3 + 0.7 * Math.random()) * (TOP - START)), usesMax = Math.random() < 0.35;
  await sleep(Math.random() * 1500);
  while (!w.done) {
    if (w.state.status !== 'live' || w.state.leader === bot.alias) { await sleep(150 + Math.random() * 300); continue; }
    // Late in the auction most bots rush, to test closing and anti-sniping under pressure.
    const rush = Math.random() < 0.15;
    // Out of budget: mostly stop, but sometimes send a bid that is too low, which must be refused.
    const broke = w.state.minNext > worth;
    if (broke && Math.random() < 0.8) { await sleep(THINK * (0.5 + Math.random())); continue; }
    // Max bidders raise their ceiling in steps, so many ceilings collide with each other.
    const amount = broke ? worth : usesMax ? Math.min(worth, Math.round(w.state.minNext * (1 + Math.random() * 0.12))) : w.state.minNext;
    const s = await sendBid(id, bot, usesMax ? 'max' : 'manual', amount);
    sent.push(s);
    if (Math.random() < 0.05) { // a client that retries a bid it already placed
      const again = await api('POST', `/api/auctions/${id}/bids`, { clientBidId: s.clientBidId, kind: s.kind, amount: s.amount }, bot.token).catch(() => null);
      if (again && again.status < 500) { duplicates++; if (again.data.seq !== s.response.seq || again.data.accepted !== s.response.accepted) duplicateMismatch++; }
    }
    await sleep(rush ? 20 : Math.random() * THINK);
  }
  // A few bids after the hammer: they must be refused, and still be recorded.
  if (i % 20 === 0) sent.push(await sendBid(id, bot, 'manual', w.state.price + 1_000_000));
}));
await sleep(1000);
const L = await must('GET', `/api/admin/auctions/${id}/ledger`, undefined, admin);

/** Independent rule check: highest amount wins, earliest breaks ties, price derived from the sequence of rivals. */
function reference(accepted: any[]) {
  const inc = (p: number) => INCREMENTS.filter(([from]) => p >= from).at(-1)![1];
  const best = new Map<string, { amount: number; seq: number }>();
  let price: number | null = null;
  for (const r of accepted) {
    const rivals = [...best].filter(([b]) => b !== r.bidderId).map(([, v]) => v.amount);
    const topRival = Math.max(0, ...rivals), mine = best.get(r.bidderId)?.amount ?? 0;
    const wasLeading = mine > 0 && mine >= topRival && [...best].sort((a, b) => b[1].amount - a[1].amount || a[1].seq - b[1].seq)[0][0] === r.bidderId;
    if (r.amount > mine) best.set(r.bidderId, { amount: r.amount, seq: r.seq });
    if (wasLeading) continue;
    if (price === null) price = r.kind === 'manual' ? r.amount : START;
    else if (r.amount > topRival) price = r.kind === 'manual' ? r.amount : Math.min(r.amount, topRival + inc(topRival));
    else price = Math.min(topRival, r.amount + inc(r.amount));
  }
  const winner = [...best].sort((a, b) => b[1].amount - a[1].amount || a[1].seq - b[1].seq)[0]?.[0] ?? null;
  return { winner, price };
}
const recorded = new Map<string, any>(L.requests.map((r: any) => [r.clientBidId, r]));
const ref = reference(L.requests.filter((r: any) => r.accepted));
const mine = sent.filter((s) => s.response.accepted).sort((a, b) => b.amount - a.amount || a.response.seq - b.response.seq)[0];
const soldEvents = L.events.filter((e: any) => e.type === 'sold').length;
const byInstance: Record<string, number> = {};
for (const r of L.requests) byInstance[r.instance] = (byInstance[r.instance] ?? 0) + 1;
const ms = sent.map((s) => s.ms).sort((a, b) => a - b), p = (q: number) => ms[Math.floor(q * (ms.length - 1))].toFixed(0);
const lostWatchers = watchers.filter((w) => w.state.price !== L.auction.price || w.state.status !== L.auction.status).length;
const wrongLines = L.events.filter((e: any) => e.announcement && (e.announcement.match(/\$[\d,.]*\d/g) ?? []).some((m: string) =>
  Math.round(Number(m.replace(/[$,]/g, '')) * 100) !== (e.payload.state.finalPrice ?? e.payload.state.price ?? START))).length;
const ext = (new Date(L.auction.endsAt).getTime() - new Date(L.auction.originalEndsAt).getTime()) / 1000;

const checks: [string, boolean, string][] = [
  ['Every bid sent was recorded', sent.every((s) => { const r = recorded.get(s.clientBidId); return r && r.amount === s.amount && r.kind === s.kind && r.bidderId === s.bidderId; }), `${sent.length} sent, ${L.requests.length} recorded`],
  ['Nothing recorded that was not sent', L.requests.length === sent.length, `${L.requests.length - sent.length} extra`],
  ['Answers given to bidders match the record', sent.every((s) => { const r = recorded.get(s.clientBidId); return r && r.seq === s.response.seq && r.accepted === s.response.accepted; }), `${sent.filter((s) => s.response.accepted).length} accepted, ${sent.filter((s) => !s.response.accepted).length} refused`],
  ['Bid order has no gaps or repeats', L.requests.every((r: any, i: number) => r.seq === i + 1), `1 to ${L.requests.length}`],
  ['Retried bids counted once', duplicateMismatch === 0, `${duplicates} deliberate retries`],
  ['Exactly one winner', L.auction.status === 'sold' && !!L.auction.winnerId && soldEvents === 1 && L.orders.length === 1, `${soldEvents} sold event, ${L.orders.length} order`],
  ['Winner is the highest bidder', L.auction.winnerId === ref.winner && L.auction.winnerId === mine?.bidderId, `highest amount ${usd(mine?.amount ?? null)}`],
  ['Final price is correct', L.auction.finalPrice === ref.price, `recorded ${usd(L.auction.finalPrice)}, independently computed ${usd(ref.price)}`],
  ['Both server instances took bids', Object.keys(byInstance).length >= 2, Object.entries(byInstance).map(([k, v]) => `${k}: ${v}`).join(', ')],
  ['Every connected bidder saw the same result', lostWatchers === 0, `${watchers.length - lostWatchers} of ${watchers.length}`],
  ['Auctioneer never said a wrong price', wrongLines === 0, `${L.events.filter((e: any) => e.announcement).length} announcements`],
  ['Extension stayed within its cap', ext <= L.auction.snipeCapS + 0.001, `extended ${ext.toFixed(1)}s, cap ${L.auction.snipeCapS}s`],
];
console.log(`\nAnswer time: median ${p(0.5)} ms, 95th percentile ${p(0.95)} ms, slowest ${p(1)} ms`);
console.log(`Bids re-sent after a connection failure: ${sent.filter((s) => s.attempts > 1).length}\n`);
for (const [name, ok, detail] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(44)} ${detail}`);
watchers.forEach((w) => w.close());
const failed = checks.filter((c) => !c[1]).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
