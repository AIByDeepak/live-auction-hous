/**
 * Bidder bots for any auction.
 *   npm run bots -- --count 8 --max-low 50 --max-high 400 --timing steady
 *   npm run bots -- --auction <id> --count 5 --timing snipe --snipe-seconds 5
 * Timing: steady (spread out), burst (all at once), snipe (last seconds), mixed.
 * Without --auction, a new demo auction is created (--duration seconds).
 */
import { parseArgs } from 'node:util';
import { must, sendBid, sleep, usd, Watcher } from './client.ts';
const { values: o } = parseArgs({ options: {
  auction: { type: 'string' }, count: { type: 'string', default: '8' }, 'max-low': { type: 'string', default: '50' }, 'max-high': { type: 'string', default: '500' },
  timing: { type: 'string', default: 'steady' }, 'snipe-seconds': { type: 'string', default: '5' }, pause: { type: 'string', default: '4' },
  duration: { type: 'string', default: '120' }, 'use-max': { type: 'string', default: '0.3' } } });
if (!['steady', 'burst', 'snipe', 'mixed'].includes(o.timing!)) throw new Error('--timing must be steady, burst, snipe or mixed');
const id = o.auction ?? (await must('POST', '/api/dev/auction', { fromCatalog: true, title: 'Bot demo', startPriceCents: 1000, durationS: Number(o.duration) })).id;
console.log(`Auction: ${process.env.PUBLIC_URL || 'http://localhost:8080'}/auction/${id}`);
const { bots } = await must('POST', '/api/dev/bots', { count: Number(o.count) });
const low = Number(o['max-low']) * 100, high = Number(o['max-high']) * 100;
const w = new Watcher(id);
while (!w.state) await sleep(100);
if (w.done) { console.log('That auction has already finished.'); process.exit(1); }
const clock = (await must('GET', '/api/auctions')).serverNow - Date.now();

await Promise.all(bots.map(async (bot: any, i: number) => {
  const limit = Math.round(low + Math.random() * (high - low));
  const mode = o.timing === 'mixed' ? ['steady', 'snipe', 'burst'][i % 3] : o.timing!;
  const useMax = Math.random() < Number(o['use-max']);
  if (mode === 'steady') await sleep(Math.random() * Number(o.pause) * 2000);
  while (!w.done) {
    const s = w.state, left = s.endsAt - (Date.now() + clock);
    if (s.status !== 'live' || s.leader === bot.alias || (mode === 'snipe' && left > Number(o['snipe-seconds']) * 1000)) { await sleep(120); continue; }
    if (s.minNext > limit) return;
    const amount = useMax ? limit : s.minNext;
    const r = await sendBid(id, bot, useMax ? 'max' : 'manual', amount);
    console.log(`${bot.alias.padEnd(18)} ${useMax ? 'max' : 'bid'} ${usd(amount).padStart(9)}  ${r.response.accepted ? (r.response.leading ? 'leading' : 'outbid at once') : r.response.reason}  via ${r.instance}`);
    await sleep(mode === 'steady' ? Number(o.pause) * (0.5 + Math.random()) * 1000 : 200 + Math.random() * 300);
  }
}));
while (!w.done) await sleep(200);
console.log(`\n${w.state.status === 'sold' ? `Sold to ${w.state.winner} for ${usd(w.state.finalPrice)}` : `Finished: ${w.state.status}`}`);
process.exit(0);
