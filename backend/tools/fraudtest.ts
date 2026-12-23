/**
 * Generates marketplaces with planted shill bidders and measures the detector.
 *   npm run fraudtest -- --markets 40 --seed 1000 --threshold 0.7
 * Weights and threshold were chosen on seeds 1-30. The default seeds (1000+) were not used for tuning.
 */
import { parseArgs } from 'node:util';
import { detect, THRESHOLD } from '../src/fraud.ts';
import { simulateMarket } from '../src/simulate.ts';

const { values: o } = parseArgs({ options: {
  markets: { type: 'string', default: '40' }, seed: { type: 'string', default: '1000' },
  threshold: { type: 'string', default: String(THRESHOLD) }, sweep: { type: 'boolean', default: false }, verbose: { type: 'boolean', default: false } } });
const markets = Array.from({ length: Number(o.markets) }, (_, i) => simulateMarket(Number(o.seed) + i));

type Tally = { planted: number; caught: number };
function run(threshold: number, deviceOnly = false) {
  const types = new Map<string, Tally>(), falseKinds = new Map<string, number>();
  let caught = 0, planted = 0, falseAlarms = 0, honestPairs = 0;
  for (const m of markets) {
    const users = new Map(m.users.map((u) => [u.id, u]));
    const flagged = new Set(deviceOnly
      ? m.users.filter((u) => u.kind !== 'seller' && u.sellerId && users.get(u.sellerId)!.deviceId === u.deviceId).map((u) => `${u.sellerId}|${u.id}`)
      : detect(m.users, m.auctions, m.bids, threshold).map((a) => `${a.sellerId}|${a.bidderId}`));
    const truth = new Map(m.planted.map((p) => [`${p.sellerId}|${p.bidderId}`, p.type]));
    const sellerOf = new Map(m.auctions.map((a) => [a.id, a.sellerId]));
    honestPairs += new Set(m.bids.map((b) => `${sellerOf.get(b.auctionId)}|${b.bidderId}`).filter((k) => !truth.has(k))).size;
    for (const [k, type] of truth) {
      const t = types.get(type) ?? { planted: 0, caught: 0 };
      t.planted++; planted++;
      if (flagged.has(k)) { t.caught++; caught++; }
      types.set(type, t);
    }
    for (const k of flagged) if (!truth.has(k)) {
      falseAlarms++;
      const kind = users.get(k.split('|')[1])!.kind;
      falseKinds.set(kind, (falseKinds.get(kind) ?? 0) + 1);
    }
  }
  return { types, falseKinds, caught, planted, falseAlarms, honestPairs };
}
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : 'n/a');
if (o.sweep) {
  console.log('threshold  caught  false alarms  precision');
  for (let t = 0.3; t <= 0.8; t += 0.05) { const x = run(t); console.log(t.toFixed(2).padEnd(10), pct(x.caught, x.planted).padEnd(7), String(x.falseAlarms).padEnd(13), pct(x.caught, x.caught + x.falseAlarms)); }
  process.exit(0);
}
const x = run(Number(o.threshold)), base = run(0, true);
console.log(`Fraud test: ${markets.length} simulated markets (seeds ${o.seed}-${Number(o.seed) + markets.length - 1}), ${markets.reduce((n, m) => n + m.auctions.length, 0)} auctions, ${markets.reduce((n, m) => n + m.bids.length, 0)} bids\n`);
console.log(`Planted shill accounts   ${x.planted}`);
console.log(`Caught                   ${x.caught}  (${pct(x.caught, x.planted)})`);
console.log(`Missed                   ${x.planted - x.caught}`);
console.log(`False alarms             ${x.falseAlarms}  out of ${x.honestPairs} honest seller-bidder pairs (${pct(x.falseAlarms, x.honestPairs)})`);
console.log(`Precision                ${pct(x.caught, x.caught + x.falseAlarms)}\n`);
console.log('By shill type');
for (const [t, v] of [...x.types].sort()) console.log(`  ${t.padEnd(20)} caught ${v.caught} of ${v.planted}  (${pct(v.caught, v.planted)})`);
console.log('\nFalse alarms by honest behaviour');
if (!x.falseKinds.size) console.log('  none');
for (const [t, n] of [...x.falseKinds].sort((a, b) => b[1] - a[1])) console.log(`  ${t.padEnd(20)} ${n}`);
console.log(`\nBaseline (same device only): caught ${base.caught} of ${base.planted}, false alarms ${base.falseAlarms}`);
if (o.verbose) for (const a of detect(markets[0].users, markets[0].auctions, markets[0].bids, Number(o.threshold))) console.log(`\n${a.score.toFixed(2)} ${a.sellerId} / ${a.bidderId}: ${a.explanation}`);
