import { q } from './db.ts';

const FACTOR: Record<string, number> = { 'Like new': 1.15, Good: 1, Fair: 0.75, 'For parts': 0.35 };
const niceRound = (c: number) => { const step = c < 5_000 ? 100 : c < 50_000 ? 500 : 2_500; return Math.max(step, Math.round(c / step) * step); };

/** Suggests prices from the seeded sold items: similar titles, adjusted for condition, weighted by similarity. */
export async function suggestPrice(title: string, category: string, condition: string) {
  const rows = await q(
    `SELECT title, category, condition, price_cents, sold_at,
            greatest(similarity(title, $1), word_similarity(title, $1) * 0.8)
              + CASE WHEN category = $2 THEN 0.15 ELSE 0 END AS score
       FROM sold_items ORDER BY score DESC, sold_at DESC LIMIT 8`, [title, category]);
  const close = rows.filter((r) => r.score >= 0.4);
  const comps = close.length >= 2 ? close : rows.filter((r) => r.category === category);
  if (!comps.length) return null;
  const mine = FACTOR[condition] ?? 1;
  const priced = comps.map((r) => ({ v: (r.price_cents / FACTOR[r.condition]) * mine, w: r.score as number })).sort((a, b) => a.v - b.v);
  const half = priced.reduce((s, p) => s + p.w, 0) / 2;
  let acc = 0;
  const estimate = priced.find((p) => (acc += p.w) >= half)!.v;
  return {
    startCents: niceRound(estimate * 0.5), reserveCents: niceRound(estimate * 0.8), estimateCents: niceRound(estimate),
    lowCents: niceRound(priced[0].v), highCents: niceRound(priced.at(-1)!.v),
    confidence: close.length >= 4 ? 'good' : close.length >= 2 ? 'fair' : 'low',
    comps: comps.slice(0, 5).map((r) => ({ title: r.title, condition: r.condition, priceCents: r.price_cents, soldAt: r.sold_at })),
  };
}
