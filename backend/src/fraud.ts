/**
 * Shill-bidding detection. Works on (seller, bidder) pairs because a shill is defined by a
 * relationship with one seller, not by any single bid. Pure function: the live scanner and
 * the fraud test both call exactly this code.
 */
export type FUser = { id: string; deviceId: string | null; ipHash: string | null; createdAt: number };
export type FAuction = { id: string; sellerId: string; startsAt: number; endsAt: number; winnerId: string | null };
export type FBid = { auctionId: string; bidderId: string; amount: number; at: number; auto: boolean };
export type Signal = { key: string; label: string; weight: number; value: number };
export type Alert = { sellerId: string; bidderId: string; score: number; signals: Signal[]; explanation: string; auctionIds: string[] };

export const THRESHOLD = 0.7;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ramp = (x: number, lo: number, hi: number) => clamp((x - lo) / (hi - lo));
const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

export function detect(users: FUser[], auctions: FAuction[], bids: FBid[], threshold = THRESHOLD): Alert[] {
  const user = new Map(users.map((u) => [u.id, u]));
  const byAuction = new Map<string, FBid[]>();
  for (const b of bids) (byAuction.get(b.auctionId) ?? byAuction.set(b.auctionId, []).get(b.auctionId)!).push(b);
  const totalAuctions = new Map<string, number>(); // bidder -> auctions entered anywhere
  const ipUsers = new Map<string, number>();
  for (const u of users) if (u.ipHash) ipUsers.set(u.ipHash, (ipUsers.get(u.ipHash) ?? 0) + 1);

  type Entry = { a: FAuction; mine: FBid[]; won: boolean; under: boolean; lastAt: number; replies: number[]; forced: number };
  const pairs = new Map<string, Entry[]>();
  for (const a of auctions) {
    const list = (byAuction.get(a.id) ?? []).sort((x, y) => x.at - y.at || x.amount - y.amount);
    if (!list.length) continue;
    const best = new Map<string, number>();
    for (const b of list) best.set(b.bidderId, Math.max(best.get(b.bidderId) ?? 0, b.amount));
    const ranked = [...best].sort((x, y) => y[1] - x[1]).map(([id]) => id);
    const leader = a.winnerId ?? ranked[0];
    const runnerUp = ranked.find((id) => id !== leader);
    for (const id of best.keys()) {
      totalAuctions.set(id, (totalAuctions.get(id) ?? 0) + 1);
      const mine = list.filter((b) => b.bidderId === id && !b.auto);
      if (!mine.length) continue;
      const replies: number[] = [];
      let forced = 0;
      for (const m of mine) {
        const i = list.indexOf(m);
        // Time from being outbid to bidding again.
        const prev = list.slice(0, i).findLastIndex((b) => b.bidderId === id);
        const outbid = prev >= 0 ? list.slice(prev + 1, i).find((b) => b.bidderId !== id) : undefined;
        if (outbid) replies.push((m.at - outbid.at) / 1000);
        if (list.slice(i + 1).some((b) => b.bidderId !== id)) forced++;
      }
      const key = `${a.sellerId}|${id}`;
      (pairs.get(key) ?? pairs.set(key, []).get(key)!).push({
        a, mine, won: leader === id, under: runnerUp === id, lastAt: mine.at(-1)!.at, replies, forced: forced / mine.length,
      });
    }
  }

  const alerts: Alert[] = [];
  for (const [key, es] of pairs) {
    const [sellerId, bidderId] = key.split('|');
    const s = user.get(sellerId), b = user.get(bidderId);
    const n = es.length, total = totalAuctions.get(bidderId)!;
    const wins = es.filter((e) => e.won).length;
    const sameDevice = !!s?.deviceId && s.deviceId === b?.deviceId;
    // An address shared by many accounts is an office or campus, not evidence.
    const sameIp = !!s?.ipHash && s.ipHash === b?.ipHash ? (ipUsers.get(s.ipHash)! <= 3 ? 1 : 0.25) : 0;
    if (n < 3 && !sameDevice) continue; // too little history to accuse anyone

    const evidence = ramp(n, 1, 5);
    const share = n / total;
    const bidsPer = es.reduce((x, e) => x + e.mine.length, 0) / n;
    const exit = median(es.map((e) => (e.lastAt - e.a.startsAt) / Math.max(1, e.a.endsAt - e.a.startsAt)));
    const reply = median(es.flatMap((e) => e.replies));
    const under = es.filter((e) => e.under).length / n;
    const forced = es.reduce((x, e) => x + e.forced, 0) / n;
    const span = median(es.map((e) => e.a.endsAt - e.a.startsAt)) / 1000;

    const signals: Signal[] = [
      { key: 'device', label: 'Uses the same device as the seller', weight: 0.45, value: sameDevice ? 1 : 0 },
      { key: 'ip', label: 'Shares a network address with the seller', weight: 0.1, value: sameIp },
      { key: 'one_seller', label: `${pct(share)} of the auctions they enter belong to this seller (${n} of ${total})`, weight: 0.17, value: ramp(share, 0.4, 0.85) * evidence },
      { key: 'never_wins', label: `Won ${wins} of ${n} auctions with this seller`, weight: 0.17, value: ramp(1 - wins / n, 0.6, 0.9) * evidence },
      { key: 'pushes', label: `${pct(forced)} of their bids were outbid, after ${bidsPer.toFixed(1)} bids per auction`, weight: 0.2, value: ramp(forced, 0.75, 1) * ramp(bidsPer, 2, 5) },
      { key: 'exits_early', label: `Usually stops at ${pct(exit || 0)} of the auction, before the closing stretch`, weight: 0.12, value: (1 - ramp(exit, 0.75, 0.95)) * evidence },
      { key: 'fast_reply', label: `Answers other bidders in about ${Math.round(reply || 0)}s`, weight: 0.24, value: Number.isNaN(reply) ? 0 : (1 - ramp(reply / span, 0.05, 0.13)) * evidence },
      { key: 'runner_up', label: `Runner-up in ${pct(under)} of these auctions`, weight: 0.05, value: ramp(under, 0.3, 0.7) * evidence },
    ].filter((x) => x.value > 0.05);
    const score = clamp(signals.reduce((x, g) => x + g.weight * g.value, 0));
    if (score < threshold) continue;
    signals.sort((x, y) => y.weight * y.value - x.weight * x.value);
    alerts.push({
      sellerId, bidderId, score, signals, auctionIds: es.map((e) => e.a.id),
      explanation: signals.filter((g) => g.weight * g.value >= 0.04).slice(0, 4).map((g) => g.label).join('. ') + '.',
    });
  }
  return alerts.sort((x, y) => y.score - x.score);
}
