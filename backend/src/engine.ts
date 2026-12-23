/**
 * Bid resolution. Pure functions: no clock, no database, no randomness.
 * The same code runs live bids, replays after a cancelled bid, and the fraud simulator.
 * All money is integer cents.
 */
export type Kind = 'manual' | 'max';
export type State = {
  startPrice: number;
  reserve: number | null;
  price: number | null; // visible price; null until the first bid
  leaderId: string | null;
  leaderMax: number | null; // hidden
};
export type Bid = { bidderId: string; kind: Kind; amount: number };
export type VisibleBid = { bidderId: string; amount: number; auto: boolean };
export type Rejection = 'below_minimum' | 'already_leading' | 'max_not_higher';
export type Result =
  | { ok: true; state: State; visible: VisibleBid[]; leaderChanged: boolean }
  | { ok: false; reason: Rejection };

/** [price from, increment] in cents. */
export const INCREMENTS: [number, number][] = [
  [0, 100], [2_500, 250], [10_000, 500], [25_000, 1_000],
  [50_000, 2_500], [100_000, 5_000], [500_000, 10_000], [1_000_000, 25_000],
];
export function increment(price: number): number {
  let inc = INCREMENTS[0][1];
  for (const [from, step] of INCREMENTS) if (price >= from) inc = step;
  return inc;
}
export const minNextBid = (s: State): number =>
  s.price === null ? s.startPrice : s.price + increment(s.price);
export const reserveMet = (s: State): boolean =>
  s.reserve === null || (s.price !== null && s.price >= s.reserve);

/** A max bid that covers the reserve moves the price straight to the reserve. */
const liftToReserve = (price: number, max: number, reserve: number | null) =>
  reserve !== null && max >= reserve && price < reserve ? reserve : price;

/**
 * `replay` skips the checks that depend on what was visible when the bid was made,
 * because a replay after a cancellation re-runs bids that were already accepted.
 */
export function resolve(s: State, b: Bid, replay = false): Result {
  // The leader can only raise their own ceiling.
  if (s.leaderId === b.bidderId) {
    if (!replay && b.kind === 'manual') return { ok: false, reason: 'already_leading' };
    if (b.amount <= s.leaderMax!)
      return replay
        ? { ok: true, state: s, visible: [], leaderChanged: false }
        : { ok: false, reason: 'max_not_higher' };
    const price = liftToReserve(s.price!, b.amount, s.reserve);
    return {
      ok: true, leaderChanged: false,
      state: { ...s, leaderMax: b.amount, price },
      visible: price > s.price! ? [{ bidderId: b.bidderId, amount: price, auto: true }] : [],
    };
  }

  if (!replay && b.amount < minNextBid(s)) return { ok: false, reason: 'below_minimum' };
  if (replay && s.price !== null && b.amount <= s.price)
    return { ok: true, state: s, visible: [], leaderChanged: false };

  if (s.leaderId === null) {
    const opening = b.kind === 'manual' ? b.amount : liftToReserve(s.startPrice, b.amount, s.reserve);
    return {
      ok: true, leaderChanged: true,
      state: { ...s, price: opening, leaderId: b.bidderId, leaderMax: b.amount },
      visible: [{ bidderId: b.bidderId, amount: opening, auto: false }],
    };
  }

  const max = s.leaderMax!;
  if (b.amount <= max) {
    // The leader's ceiling holds. An equal ceiling goes to whoever set it first.
    const price = Math.min(max, b.amount + increment(b.amount));
    return {
      ok: true, leaderChanged: false,
      state: { ...s, price },
      visible: [
        { bidderId: b.bidderId, amount: b.amount, auto: false },
        { bidderId: s.leaderId, amount: price, auto: true },
      ],
    };
  }
  // The challenger wins; the old leader's ceiling is used up and becomes visible.
  const price = b.kind === 'manual'
    ? b.amount
    : liftToReserve(Math.min(b.amount, max + increment(max)), b.amount, s.reserve);
  return {
    ok: true, leaderChanged: true,
    state: { ...s, price, leaderId: b.bidderId, leaderMax: b.amount },
    visible: [
      ...(max > s.price! ? [{ bidderId: s.leaderId, amount: max, auto: true }] : []),
      { bidderId: b.bidderId, amount: price, auto: false },
    ],
  };
}

/** Anti-sniping: returns the new end time in ms, or null if nothing changes. */
export function extendedEnd(
  nowMs: number, endsMs: number, originalEndsMs: number, windowS: number, capS: number,
): number | null {
  if (endsMs - nowMs > windowS * 1000) return null;
  const next = Math.min(nowMs + windowS * 1000, originalEndsMs + capS * 1000);
  return next > endsMs ? next : null;
}
