import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rng } from '../src/catalog.ts';
import { extendedEnd, increment, minNextBid, resolve, type Bid, type State } from '../src/engine.ts';

const fresh = (over: Partial<State> = {}): State => ({ startPrice: 1000, reserve: null, price: null, leaderId: null, leaderMax: null, ...over });
const play = (s: State, ...bids: [string, 'manual' | 'max', number][]) => {
  for (const [bidderId, kind, amount] of bids) { const r = resolve(s, { bidderId, kind, amount }); assert.ok(r.ok, `${bidderId} ${amount} rejected`); s = r.state; }
  return s;
};

test('increments follow the price ranges', () => {
  for (const [p, i] of [[0, 100], [2499, 100], [2500, 250], [9999, 250], [10000, 500], [100000, 5000], [2000000, 25000]]) assert.equal(increment(p), i);
});
test('a max bid opens at the starting price, not at the maximum', () => {
  assert.deepEqual(play(fresh(), ['a', 'max', 9000]), { ...fresh(), price: 1000, leaderId: 'a', leaderMax: 9000 });
});
test('two competing max bids: higher wins at one increment above the lower', () => {
  const s = play(fresh(), ['a', 'max', 20000], ['b', 'max', 30000]);
  assert.equal(s.leaderId, 'b'); assert.equal(s.price, 20500);
});
test('equal max bids: the earlier one keeps the lead at that price', () => {
  const s = play(fresh(), ['a', 'max', 20000], ['b', 'max', 20000]);
  assert.equal(s.leaderId, 'a'); assert.equal(s.price, 20000);
});
test('the winner never pays more than their maximum', () => {
  const s = play(fresh(), ['a', 'max', 20000], ['b', 'max', 20100]);
  assert.equal(s.leaderId, 'b'); assert.equal(s.price, 20100);
});
test('a max bid answers a manual bid automatically', () => {
  const r = resolve(play(fresh(), ['a', 'max', 20000]), { bidderId: 'b', kind: 'manual', amount: 5000 });
  assert.ok(r.ok); assert.equal(r.state.price, 5250); assert.equal(r.state.leaderId, 'a');
  assert.deepEqual(r.visible.map((v) => [v.bidderId, v.amount, v.auto]), [['b', 5000, false], ['a', 5250, true]]);
});
test('bids under the minimum, and bidding against yourself, are rejected', () => {
  const s = play(fresh(), ['a', 'manual', 1000]);
  assert.deepEqual(resolve(s, { bidderId: 'b', kind: 'manual', amount: 1099 }), { ok: false, reason: 'below_minimum' });
  assert.deepEqual(resolve(s, { bidderId: 'a', kind: 'manual', amount: 5000 }), { ok: false, reason: 'already_leading' });
  assert.deepEqual(resolve(s, { bidderId: 'a', kind: 'max', amount: 1000 }), { ok: false, reason: 'max_not_higher' });
});
test('a max bid that covers the reserve moves the price to the reserve', () => {
  assert.equal(play(fresh({ reserve: 15000 }), ['a', 'max', 20000]).price, 15000);
  assert.equal(play(fresh({ reserve: 25000 }), ['a', 'max', 20000]).price, 1000);
});
test('anti-sniping extends only inside the window and never past the cap', () => {
  assert.equal(extendedEnd(0, 31_000, 31_000, 30, 60), null);
  assert.equal(extendedEnd(10_000, 31_000, 31_000, 30, 60), 40_000);
  assert.equal(extendedEnd(85_000, 90_000, 31_000, 30, 60), 91_000);
  assert.equal(extendedEnd(90_000, 91_000, 31_000, 30, 60), null);
});
test('property: 3,000 random auctions keep every invariant', () => {
  for (let seed = 1; seed <= 3000; seed++) {
    const r = rng(seed); let s = fresh({ reserve: r() < 0.4 ? 12000 : null });
    const accepted: (Bid & { n: number })[] = [];
    for (let n = 0; n < 40; n++) {
      const b: Bid = { bidderId: 'abcdef'[Math.floor(r() * 6)], kind: r() < 0.5 ? 'max' : 'manual', amount: Math.floor(minNextBid(s) * (0.8 + r() * 0.8)) };
      const before = s, res = resolve(s, b);
      if (!res.ok) continue;
      s = res.state; accepted.push({ ...b, n });
      assert.ok(s.price! >= (before.price ?? 0), 'price never falls');
      assert.ok(s.price! <= s.leaderMax!, 'leader never pays above their max');
      for (let i = 1; i < res.visible.length; i++) assert.ok(res.visible[i].amount >= res.visible[i - 1].amount, 'history rises');
      if (res.visible.length) assert.equal(res.visible.at(-1)!.amount, s.price);
    }
    // Highest amount wins; ties go to whoever offered it first.
    const best = accepted.reduce((x, y) => (y.amount > x.amount ? y : x), accepted[0]);
    if (best) { assert.equal(s.leaderId, best.bidderId); assert.equal(s.leaderMax, best.amount); }
  }
});
