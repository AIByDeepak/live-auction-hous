import { tx, q, type Row } from './db.ts';
import { emit, enqueue } from './bidding.ts';

/**
 * Every instance runs this loop. Row locks and re-checking the condition under the lock
 * make each transition happen exactly once, so there is no leader election to go wrong.
 */
const DUE: Record<string, string> = {
  start: `status = 'scheduled' AND starts_at <= clock_timestamp()`,
  close: `status = 'live' AND ends_at <= clock_timestamp()`,
  once: `status = 'live' AND leader_id IS NOT NULL AND going_stage = 0 AND ends_at <= clock_timestamp() + interval '10 seconds' AND ends_at > clock_timestamp()`,
  twice: `status = 'live' AND leader_id IS NOT NULL AND going_stage = 1 AND ends_at <= clock_timestamp() + interval '5 seconds' AND ends_at > clock_timestamp()`,
};

async function step(kind: keyof typeof DUE, id: string) {
  await tx(async (c) => {
    // Waiting for the row (rather than SKIP LOCKED) keeps a busy auction from starving its own close.
    await c.query('SELECT 1 FROM auctions WHERE id = $1 FOR UPDATE', [id]);
    const a: Row | undefined = (await c.query(`SELECT * FROM auctions WHERE id = $1 AND ${DUE[kind]}`, [id])).rows[0];
    if (!a) return; // another instance did it, or a late bid moved the end
    if (kind === 'start') {
      const { rows: [r] } = await c.query(
        `UPDATE auctions SET status='live', starts_at = now(), ends_at = now() + make_interval(secs => duration_s),
                original_ends_at = now() + make_interval(secs => duration_s) WHERE id = $1 RETURNING *`, [id]);
      await emit(c, r, 'opened', 'opened');
    } else if (kind === 'close') {
      const sold = a.leader_id && (a.reserve_cents === null || a.price_cents >= a.reserve_cents);
      const { rows: [r] } = await c.query(
        `UPDATE auctions SET status=$2, winner_id=$3, final_price_cents=$4, closed_at=now() WHERE id=$1 RETURNING *`,
        [id, sold ? 'sold' : 'unsold', sold ? a.leader_id : null, sold ? a.price_cents : null]);
      if (sold) {
        const { rows: [o] } = await c.query(
          `INSERT INTO orders (auction_id, buyer_id, amount_cents, rank, status) VALUES ($1,$2,$3,1,'charging') RETURNING id`,
          [id, a.leader_id, a.price_cents]);
        await enqueue(c, 'notify_winner', o.id, { orderId: o.id });
        await enqueue(c, 'charge_order', o.id, { orderId: o.id });
      } else await enqueue(c, 'suggest_relist', id, { auctionId: id });
      await emit(c, r, sold ? 'sold' : 'unsold', sold ? 'sold' : 'unsold');
    } else {
      a.going_stage = kind === 'once' ? 1 : 2;
      await c.query('UPDATE auctions SET going_stage = $2 WHERE id = $1', [id, a.going_stage]);
      await emit(c, a, `going_${kind}`, kind === 'once' ? 'going_once' : 'going_twice');
    }
  });
}

export function startScheduler() {
  let stopped = false;
  (async () => {
    while (!stopped) {
      for (const kind of Object.keys(DUE)) {
        try {
          const due = await q(`SELECT id FROM auctions WHERE ${DUE[kind]} LIMIT 50`);
          await Promise.all(due.map((r) => step(kind, r.id)));
        } catch (e) { console.error(`scheduler ${kind}:`, (e as Error).message); }
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  return () => { stopped = true; };
}
