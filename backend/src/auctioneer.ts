/**
 * The auctioneer never lets a language model state a fact. A model may only write
 * sentence templates ahead of time; the server fills in {price} and {bidder} from the
 * event it is committing, inside the same transaction. A template that contains a digit,
 * a number word, a currency or an unknown placeholder is thrown away.
 */
export type Line = 'opened' | 'high_bid' | 'held' | 'extended' | 'going_once' | 'going_twice'
  | 'sold' | 'unsold' | 'bid_cancelled' | 'reopened' | 'cancelled';
export type Phrases = Partial<Record<Line, string[]>>;

export const DEFAULTS: Record<Line, string[]> = {
  opened: ['Bidding is open. We start at {price}.'],
  high_bid: ['New high bid: {price}.', '{price} from {bidder}.', 'We have {price}, thank you {bidder}.', '{bidder} takes it to {price}.'],
  held: ['{bidder} holds on at {price}.', 'Still with {bidder}, now {price}.'],
  extended: ['Late bid, so we stay open. {price} with {bidder}.'],
  going_once: ['Going once at {price}…'],
  going_twice: ['Going twice at {price}…'],
  sold: ['Sold to {bidder} for {price}.'],
  unsold: ['No sale. This one goes back to the seller.'],
  bid_cancelled: ['A bid was cancelled by the house. We stand at {price}.'],
  reopened: ['A bid was cancelled by the house. Bidding is open again at {price}.'],
  cancelled: ['This auction was cancelled by the house.'],
};
const NEEDS_PRICE: Line[] = ['opened', 'high_bid', 'held', 'extended', 'going_once', 'going_twice', 'sold', 'bid_cancelled', 'reopened'];
/** Lines a model may restyle. Outcomes and house notices always use the fixed wording. */
export const STYLED: Line[] = ['opened', 'high_bid', 'held'];

const NUMBER_WORDS = /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|grand|half|double|triple|dozen)\b/i;
const FALSE_CLAIMS = /\b(sold|once|twice|final|reserve|winner|wins|won|closed|closing|last|record|extended|cancelled|second|seconds|minutes?)\b/i;

export function validTemplate(line: Line, t: unknown): t is string {
  if (typeof t !== 'string' || t.length < 5 || t.length > 110) return false;
  const holes = [...t.matchAll(/\{(\w*)\}/g)].map((m) => m[1]);
  if (holes.some((h) => h !== 'price' && h !== 'bidder')) return false;
  if (NEEDS_PRICE.includes(line) && holes.filter((h) => h === 'price').length !== 1) return false;
  if (line === 'opened' && holes.includes('bidder')) return false;
  const rest = t.replace(/\{\w*\}/g, '');
  return !/[\p{N}{}$€£₹¥<>\n]/u.test(rest) && !NUMBER_WORDS.test(rest) && !FALSE_CLAIMS.test(rest);
}
export function cleanPhrases(raw: unknown): Phrases {
  const out: Phrases = {};
  for (const line of STYLED) {
    const list = (raw as any)?.[line];
    if (Array.isArray(list)) {
      const ok = list.filter((t) => validTemplate(line, t)).slice(0, 8);
      if (ok.length) out[line] = ok;
    }
  }
  return out;
}

export const money = (cents: number): string =>
  '$' + (cents / 100).toLocaleString('en-US', cents % 100 ? { minimumFractionDigits: 2 } : {});

export function announce(line: Line, seq: number, facts: { price?: number | null; bidder?: string | null }, phrases?: Phrases | null): string {
  const options = phrases?.[line]?.length ? phrases[line]! : DEFAULTS[line];
  return options[seq % options.length]
    .replace('{price}', facts.price != null ? money(facts.price) : 'the opening price')
    .replace('{bidder}', () => facts.bidder ?? 'the room');
}
