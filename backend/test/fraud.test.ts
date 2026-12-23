import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detect } from '../src/fraud.ts';
import { simulateMarket } from '../src/simulate.ts';

test('no shills planted: the detector sees too little history in single auctions to accuse anyone', () => {
  const m = simulateMarket(5, { shillSellers: 0 });
  const one = m.auctions[0];
  assert.deepEqual(detect(m.users, [one], m.bids.filter((b) => b.auctionId === one.id)), []);
});
test('an obvious shill is flagged with an explanation', () => {
  const m = simulateMarket(6, { types: ['same_device'] });
  const flagged = new Set(detect(m.users, m.auctions, m.bids).map((a) => `${a.sellerId}|${a.bidderId}`));
  for (const p of m.planted) assert.ok(flagged.has(`${p.sellerId}|${p.bidderId}`));
  assert.match(detect(m.users, m.auctions, m.bids)[0].explanation, /seller/);
});
