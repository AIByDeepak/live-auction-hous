/**
 * A simulated marketplace with planted shill bidders, built on the real bid engine.
 * Honest behaviour deliberately includes people who look suspicious, so false alarms are possible.
 */
import { CATALOG, rng } from './catalog.ts';
import { minNextBid, resolve, type Kind, type State } from './engine.ts';
import type { FAuction, FBid, FUser } from './fraud.ts';

export type ShillType = 'same_device' | 'separate_identity' | 'ring' | 'camouflaged';
export type SimUser = FUser & { kind: string; sellerId?: string };
export type SimAuction = FAuction & { title: string; category: string; startPrice: number; finalPrice: number | null };
export type SimRequest = { auctionId: string; bidderId: string; kind: Kind; amount: number; at: number; visible: { bidderId: string; amount: number; auto: boolean }[] };
export type Market = { users: SimUser[]; auctions: SimAuction[]; bids: FBid[]; requests: SimRequest[]; planted: { sellerId: string; bidderId: string; type: ShillType }[] };

type Agent = { id: string; next: number; act: (t: number, s: State) => { bid?: { kind: Kind; amount: number }; next: number | null } };

export function simulateMarket(seed: number, opts: { sellers?: number; honest?: number; shillSellers?: number; types?: ShillType[] } = {}): Market {
  const r = rng(seed * 7919 + 17);
  const between = (a: number, b: number) => a + r() * (b - a);
  const int = (a: number, b: number) => Math.floor(between(a, b + 1));
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const nSellers = opts.sellers ?? 10, nHonest = opts.honest ?? 70, nShillSellers = opts.shillSellers ?? 3;
  const types: ShillType[] = opts.types ?? ['same_device', 'separate_identity', 'ring', 'camouflaged'];
  const now = 1_750_000_000_000, D = 600_000;

  const users: SimUser[] = [], planted: Market['planted'] = [];
  const add = (kind: string, more: Partial<SimUser> = {}) => {
    const id = `${kind}-${users.length}`;
    users.push({ id, kind, deviceId: `dev-${users.length}`, ipHash: `ip-${users.length}`, createdAt: now - int(1, 700) * 86_400_000, ...more });
    return users.at(-1)!;
  };
  const sellers = Array.from({ length: nSellers }, () => add('seller'));
  const mix = ['casual', 'casual', 'casual', 'proxy', 'proxy', 'sniper', 'bargain'];
  const honest = Array.from({ length: nHonest }, () => add(pick(mix)));
  // Honest people who resemble shills.
  for (const s of sellers.slice(0, 4)) honest.push(add('collector', { sellerId: s.id }));
  for (const s of sellers.slice(4, 7)) honest.push(add('loyal_low_budget', { sellerId: s.id }));
  for (let i = 0; i < 2; i++) honest.push(add('housemate', { ipHash: sellers[7 + i].ipHash, sellerId: sellers[7 + i].id }));
  for (let i = 0; i < 5; i++) honest.push(add('campus', { ipHash: sellers[9 % nSellers].ipHash }));

  const crooked = [...sellers].sort(() => r() - 0.5).slice(0, nShillSellers);
  const shills = new Map<string, SimUser[]>();
  for (const s of crooked) {
    const type = pick(types);
    const crew = Array.from({ length: type === 'ring' ? 2 : 1 }, () =>
      add(`shill_${type}`, type === 'same_device' ? { deviceId: s.deviceId, ipHash: s.ipHash, sellerId: s.id } : { sellerId: s.id }));
    shills.set(s.id, crew);
    for (const b of crew) planted.push({ sellerId: s.id, bidderId: b.id, type });
  }

  const auctions: SimAuction[] = [], bids: FBid[] = [], requests: SimRequest[] = [];
  const categories = Object.keys(CATALOG);
  for (const seller of sellers) for (let k = int(5, 9); k > 0; k--) {
    const category = pick(categories), [title, typical] = pick(CATALOG[category]);
    const value = typical * 100 * between(0.8, 1.25);
    const a: SimAuction = {
      id: `a-${auctions.length}`, sellerId: seller.id, title, category, winnerId: null, finalPrice: null,
      startPrice: Math.max(100, Math.round((value * between(0.25, 0.5)) / 100) * 100), startsAt: now - int(2, 80) * 86_400_000 + int(0, 80_000) * 1000, endsAt: 0,
    };
    a.endsAt = a.startsAt + D;
    auctions.push(a);

    const manual = (id: string, worth: number, first: number, delay: () => number, stopAt = D, jump = 0.15): Agent => ({
      id, next: first,
      act: (t, s) => {
        const need = minNextBid(s);
        if (t > stopAt || need > worth) return { next: null };
        const amount = r() < jump ? Math.min(Math.floor(worth), need + int(1, 3) * 500) : need;
        return { bid: { kind: 'manual', amount: Math.max(need, amount) }, next: t + delay() };
      },
    });
    const once = (id: string, worth: number, at: number): Agent => ({
      id, next: at, act: (_t, s) => (minNextBid(s) > worth ? { next: null } : { bid: { kind: 'max', amount: Math.floor(worth) }, next: null }),
    });
    const honestAgent = (u: SimUser): Agent => {
      const worth = value * Math.exp(between(-0.45, 0.3));
      switch (u.kind) {
        case 'sniper': return once(u.id, worth, between(0.965, 0.998) * D);
        case 'proxy': return once(u.id, worth, between(0.02, 0.9) * D);
        case 'bargain': return manual(u.id, worth * 0.6, between(0, 0.4) * D, () => between(30, 200) * 1000);
        case 'collector': return manual(u.id, value * between(0.85, 1.25), between(0.1, 0.7) * D, () => between(15, 120) * 1000);
        case 'loyal_low_budget': return manual(u.id, value * between(0.5, 0.85), between(0, 0.5) * D, () => between(15, 140) * 1000);
        default: return manual(u.id, worth, between(0, 0.8) * D, () => between(20, 200) * 1000);
      }
    };
    const chosen = new Set<SimUser>();
    for (let i = int(3, 8); i > 0; i--) chosen.add(pick(honest.filter((u) => !['collector', 'loyal_low_budget'].includes(u.kind))));
    for (const u of honest) if (u.sellerId === seller.id && r() < 0.75) chosen.add(u);
      else if (['collector', 'loyal_low_budget'].includes(u.kind) && u.sellerId !== seller.id && r() < 0.05) chosen.add(u);
    const agents = [...chosen].map(honestAgent);
    for (const b of shills.get(seller.id) ?? []) {
      if (r() < 0.12) continue;
      const sly = b.kind === 'shill_camouflaged';
      const push = value * (sly ? between(0.55, 0.85) : between(0.65, 0.9));
      agents.push(manual(b.id, push, between(0.02, 0.25) * D, () => (sly ? between(10, 90) : between(3, 25)) * 1000, between(0.75, 0.93) * D, 0.05));
    }
    // A camouflaged shill also bids normally elsewhere to look like everyone else.
    for (const u of users) if (u.kind === 'shill_camouflaged' && u.sellerId !== seller.id && r() < 0.1) agents.push(honestAgent({ ...u, kind: 'casual' }));

    let s: State = { startPrice: a.startPrice, reserve: null, price: null, leaderId: null, leaderMax: null };
    for (let guard = 0; guard < 4000; guard++) {
      const agent = agents.filter((x) => x.next < D).sort((x, y) => x.next - y.next)[0];
      if (!agent) break;
      const t = agent.next;
      if (s.leaderId === agent.id) { agent.next = t + between(5, 30) * 1000; continue; }
      const { bid, next } = agent.act(t, s);
      agent.next = next ?? Infinity;
      if (!bid) continue;
      const res = resolve(s, { bidderId: agent.id, ...bid });
      if (!res.ok) continue;
      s = res.state;
      requests.push({ auctionId: a.id, bidderId: agent.id, ...bid, at: a.startsAt + t, visible: res.visible });
      for (const v of res.visible) bids.push({ auctionId: a.id, at: a.startsAt + t, ...v });
    }
    a.winnerId = s.leaderId;
    a.finalPrice = s.price;
  }
  return { users, auctions, bids, requests, planted };
}
