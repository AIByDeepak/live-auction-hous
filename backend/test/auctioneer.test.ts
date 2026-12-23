import assert from 'node:assert/strict';
import { test } from 'node:test';
import { announce, cleanPhrases, DEFAULTS, validTemplate, type Line } from '../src/auctioneer.ts';

test('model lines that could state a wrong fact are rejected', () => {
  for (const bad of ['New bid of $420!', '{price}, or is it {price}?', 'We have four hundred, {price}', 'Sold at {price}', 'Going once, {price}', '{price} from {winner}', 'A bid is in!', '{price} ₹', '{price} and ٤٢', 'Reserve met at {price}', '{price} <b>now</b>'])
    assert.equal(validTemplate('high_bid', bad), false, bad);
  for (const good of ['{price} on the floor, lovely.', 'Thank you {bidder}, {price} it is.']) assert.equal(validTemplate('high_bid', good), true, good);
  assert.equal(validTemplate('opened', '{bidder} opens at {price}'), false);
});
test('cleanPhrases survives junk from a model', () => {
  for (const junk of [null, 5, 'x', {}, { high_bid: 'no' }, { high_bid: [1, null] }]) assert.deepEqual(cleanPhrases(junk), {});
  assert.deepEqual(cleanPhrases({ high_bid: ['{price} please', 'Now $5'], sold: ['{price} hooray'] }), { high_bid: ['{price} please'] });
});
test('every line states the exact price it was given', () => {
  for (const line of Object.keys(DEFAULTS) as Line[]) for (let seq = 0; seq < 6; seq++) {
    const t = announce(line, seq, { price: 123456, bidder: 'Amber Otter 21' });
    for (const m of t.match(/\$[\d,.]*\d/g) ?? []) assert.equal(m, '$1,234.56');
    assert.doesNotMatch(t, /[{}]/);
  }
});
