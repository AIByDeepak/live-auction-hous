import { randomUUID } from 'node:crypto';
import { hashPassword } from './auth.ts';
import { ART, CATALOG, rng } from './catalog.ts';
import { tx, type Client } from './db.ts';
import { simulateMarket } from './simulate.ts';

export const DEMO_PASSWORD = 'demo1234';
const NAMES = ['Asha', 'Ben', 'Chitra', 'Diego', 'Elena', 'Farid', 'Grace', 'Hiro', 'Ines', 'Jonas', 'Kavya', 'Liam', 'Mei', 'Nikhil', 'Olu', 'Priya', 'Quinn', 'Rosa', 'Sam', 'Tara', 'Umar', 'Vera', 'Wei', 'Ximena', 'Yusuf', 'Zoe'];
const LAST = ['Rao', 'Clark', 'Mehta', 'Silva', 'Novak', 'Khan', 'Okoye', 'Tanaka', 'Costa', 'Berg', 'Iyer', 'Walsh'];

export async function seedIfEmpty() {
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(7000)');
    if ((await c.query('SELECT 1 FROM users LIMIT 1')).rowCount) return;
    await seed(c);
    console.log('Seeded demo data.');
  });
}
async function seed(c: Client) {
  const r = rng(2026);
  const pw = await hashPassword(DEMO_PASSWORD);
  const ids: Record<string, string> = {};
  for (const [email, name, alias, role, card] of [
    ['admin@demo.test', 'House Admin', 'House', 'admin', null],
    ['seller@demo.test', 'Meera Kapoor', 'Kapoor Vintage', 'seller', null],
    ['asha@demo.test', 'Asha Rao', 'Amber Otter 21', 'bidder', 'sim_ok'],
    ['ben@demo.test', 'Ben Clark', 'Brisk Falcon 48', 'bidder', 'sim_ok'],
    ['declined@demo.test', 'Dev Mehta', 'Dusty Heron 77', 'bidder', 'sim_decline'],
  ] as const) {
    ids[email] = (await c.query(
      `INSERT INTO users (email, name, alias, role, password_hash, device_id, ip_hash, payment_provider, payment_method, card_label)
       VALUES ($1::text,$2,$3,$4,$5,'demo-'||$1,md5($1),$6,$7,$8) RETURNING id`,
      [email, name, alias, role, pw, card && 'simulated', card, card && (card === 'sim_ok' ? 'Test card that will be charged' : 'Test card that will be declined')])).rows[0].id;
  }
  const photo: Record<string, string> = {};
  for (const [category, svg] of Object.entries(ART))
    photo[category] = (await c.query(`INSERT INTO photos (owner_id, mime, data) VALUES ($1,'image/svg+xml',$2) RETURNING id`, [ids['seller@demo.test'], Buffer.from(svg)])).rows[0].id;

  // Sold items used for price suggestions.
  const factor: Record<string, number> = { 'Like new': 1.15, Good: 1, Fair: 0.75, 'For parts': 0.35 };
  for (const [category, items] of Object.entries(CATALOG)) for (const [title, typical] of items) for (let i = 0; i < 5; i++) {
    const condition = ['Like new', 'Good', 'Good', 'Fair', 'For parts'][Math.floor(r() * 5)];
    await c.query(`INSERT INTO sold_items (title, category, condition, price_cents, sold_at) VALUES ($1,$2,$3,$4, current_date - $5::int)`,
      [title, category, condition, Math.round(typical * factor[condition] * (0.85 + r() * 0.3)) * 100, Math.floor(r() * 365)]);
  }

  // Past auctions with planted shills, so the admin has real alerts to review from the start.
  const m = simulateMarket(42, { sellers: 10, honest: 50, shillSellers: 3 });
  const uid = new Map(m.users.map((u) => [u.id, randomUUID()])), aid = new Map(m.auctions.map((a) => [a.id, randomUUID()]));
  const shift = Date.now() - 1_750_000_000_000;
  for (const [i, u] of m.users.entries())
    await c.query(
      `INSERT INTO users (id, email, name, alias, role, password_hash, device_id, ip_hash, payment_provider, payment_method, card_label, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'simulated','sim_ok','Test card that will be charged',$9)`,
      [uid.get(u.id), `member${i + 1}@demo.test`, `${NAMES[i % NAMES.length]} ${LAST[(i * 5) % LAST.length]}`, `Member ${100 + i}`, u.kind === 'seller' ? 'seller' : 'bidder', pw, u.deviceId, u.ipHash, new Date(u.createdAt + shift - 90 * 86_400_000)]);
  for (const a of m.auctions) {
    const mine = m.requests.filter((q) => q.auctionId === a.id);
    await c.query(
      `INSERT INTO auctions (id, seller_id, title, category, photo_ids, start_price_cents, status, starts_at, ends_at, original_ends_at, duration_s, price_cents, leader_id, leader_max_cents, winner_id, final_price_cents, bid_count, request_seq, closed_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,600,$10,$11,$10,$11,$10,$12,$13,$9,$8)`,
      [aid.get(a.id), uid.get(a.sellerId), a.title, a.category, [photo[a.category]], a.startPrice, a.winnerId ? 'sold' : 'unsold', new Date(a.startsAt + shift), new Date(a.endsAt + shift),
        a.finalPrice, a.winnerId && uid.get(a.winnerId), mine.reduce((n, q) => n + q.visible.length, 0), mine.length]);
    for (const [i, q] of mine.entries()) {
      const id = randomUUID(), at = new Date(q.at + shift);
      await c.query(`INSERT INTO bid_requests (id, auction_id, seq, bidder_id, client_bid_id, kind, amount_cents, accepted, response, instance, received_at) VALUES ($1,$2,$3,$4,$1,$5,$6,true,'{}','seed',$7)`,
        [id, aid.get(a.id), i + 1, uid.get(q.bidderId), q.kind, q.amount, at]);
      for (const v of q.visible)
        await c.query('INSERT INTO bids (auction_id, request_id, bidder_id, amount_cents, auto, placed_at) VALUES ($1,$2,$3,$4,$5,$6)', [aid.get(a.id), id, uid.get(v.bidderId), v.amount, v.auto, at]);
    }
  }

  // Auctions to try straight away: some live at once, some upcoming.
  const live: [string, string, string, number, number | null, number, number][] = [
    ['Cameras', 'Leica M3 rangefinder camera', 'Double-stroke M3 body in chrome. Light brassing on the corners, shutter fires at all speeds.', 60000, 110000, 0, 900],
    ['Furniture', 'Mid-century teak lounge chair', 'Solid teak frame, reupholstered seat. Small ring mark on the left arm.', 20000, null, 0, 1500],
    ['Electronics', 'Technics SL-1200 turntable', 'Direct drive turntable, original lid included. Pitch fader recently cleaned.', 25000, 48000, 0, 2400],
    ['Ceramics', 'Art pottery vase, signed', 'Hand-painted vase, signed on the base. No chips or repairs visible.', 9000, null, 0, 3600],
    ['Watches', 'Omega Seamaster 1968 automatic watch', 'Steel case, silver dial with even patina. Running, not recently serviced.', 45000, 80000, 600, 1200],
    ['Musical instruments', 'Roland Juno-106 synthesizer', 'All six voices working. Two slider caps replaced.', 80000, 140000, 1800, 1800],
    ['Vinyl records', 'Jazz LP collection, 25 records', 'Mixed jazz LPs, sleeves good to very good.', 8000, null, 3600, 1800],
  ];
  for (const [category, title, description, start, reserve, delay, duration] of live)
    await c.query(
      `INSERT INTO auctions (seller_id, title, description, category, photo_ids, start_price_cents, reserve_cents, status, starts_at, ends_at, duration_s)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'scheduled', now() + make_interval(secs => $8), now() + make_interval(secs => $8 + $9), $9)`,
      [ids['seller@demo.test'], title, description, category, [photo[category]], start, reserve, delay, duration]);
}
