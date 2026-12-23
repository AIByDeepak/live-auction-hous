/**
 * Walks through every feature in the brief against the running stack and checks the outcome.
 *   docker compose run --rm tools featuretest
 * Takes about a minute and a half. Uses the demo accounts, and puts them back afterwards.
 */
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { api, BASE, must, sleep, usd, Watcher } from './client.ts';

let failed = 0;
const check = (name: string, ok: unknown, detail: unknown = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(58)} ${detail}`); };
const part = (t: string) => console.log(`\n${t}`);
const login = async (n: string) => { const r = await must('POST', '/api/auth/login', { email: `${n}@demo.test`, password: 'demo1234' }); return { ...r.user, token: r.token } as { id: string; alias: string; token: string }; };
const [asha, ben, dev, admin, seller] = await Promise.all(['asha', 'ben', 'declined', 'admin', 'seller'].map(login));
type U = typeof asha;
const bid = (id: string, u: U, kind: string, amount: number, clientBidId = randomUUID()) => must('POST', `/api/auctions/${id}/bids`, { clientBidId, kind, amount }, u.token);
const get = (id: string, u?: U) => must('GET', `/api/auctions/${id}`, undefined, u?.token);
const make = async (o: object) => (await must('POST', '/api/dev/auction', { title: 'Feature test', startPriceCents: 1000, durationS: 6, snipeWindowS: 0, snipeCapS: 0, ...o })).id as string;
async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, seconds = 30): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) { const v = await fn(); if (v) return v; }
  throw new Error(`Timed out waiting for: ${what}`);
}
const live = (id: string) => until('auction to open', async () => (await get(id)).state.status === 'live');
const closed = (id: string) => until('auction to close', async () => { const a = await get(id); return ['sold', 'unsold'].includes(a.state.status) && a; }, 60);
const order = (id: string, u: U, status: string) => until(`order ${status}`, async () => (await must('GET', '/api/me/orders', undefined, u.token)).find((o: any) => o.auctionId === id && o.status === status));

part('Bidding');
{
  const [a, b] = await Promise.all([make({ durationS: 20 }), make({ durationS: 20 })]);
  await Promise.all([live(a), live(b)]);
  await Promise.all([bid(a, asha, 'manual', 1000), bid(b, ben, 'manual', 3000)]);
  const [sa, sb] = await Promise.all([get(a), get(b)]);
  check('Several auctions run at once without mixing', sa.state.price === 1000 && sb.state.price === 3000);
  check('Increment depends on the price range', sa.state.minNext === 1100 && sb.state.minNext === 3250, `${usd(1000)} needs ${usd(sa.state.minNext)}, ${usd(3000)} needs ${usd(sb.state.minNext)}`);
  await bid(a, ben, 'max', 20000);
  const r = await bid(a, asha, 'max', 30000);
  check('Two competing maximums resolve correctly', r.leading && r.price === 20500, `$200 against $300 gives ${usd(r.price)}`);
  check('A hidden maximum is not shown to others', !JSON.stringify(await get(a, ben)).includes('30000') && (await get(a, asha)).myMax === 30000);
  check('A bid that is too low is refused', (await bid(a, ben, 'manual', 20600)).reason === 'below_minimum');
  const same = randomUUID(), one = await bid(b, asha, 'manual', 5000, same), two = await bid(b, asha, 'manual', 5000, same);
  check('The same bid sent twice counts once', two.duplicate && one.seq === two.seq);
  const seen = new Set<string>(); for (let i = 0; i < 8; i++) seen.add((await api('GET', '/api/health')).instance);
  check('Both servers answer behind the load balancer', seen.size === 2, [...seen].sort().join(', '));
}
part('Countdown and late bids');
{
  const t: number[] = [];
  for (let i = 0; i < 4; i++) t.push(await new Promise<number>((ok, no) => { // each connection may land on a different server
    const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws'); let sent = 0;
    ws.on('open', () => { sent = performance.now(); ws.send(JSON.stringify({ t: 'clock', c: 1 })); });
    ws.on('message', (m) => { const now = performance.now(); ok(JSON.parse(String(m)).s - (sent + now) / 2); ws.close(); }); ws.on('error', no);
  }));
  check('Both servers tell the same time', Math.max(...t) - Math.min(...t) < 100, `within ${(Math.max(...t) - Math.min(...t)).toFixed(1)} ms`);
  const id = await make({ durationS: 6, snipeWindowS: 5, snipeCapS: 7 }); await live(id);
  const w = new Watcher(id); await until('room', async () => w.state);
  const first = w.state.endsAt; await sleep(first - Date.now() - 1500);
  const r = await bid(id, asha, 'manual', 1000);
  check('A late bid extends the auction', r.accepted && r.endsAt - first > 2000, `by ${((r.endsAt - first) / 1000).toFixed(1)}s`);
  await sleep(3500); await bid(id, ben, 'manual', 2000); await sleep(1500);
  const last = await bid(id, asha, 'manual', 5000);
  check('Extensions stop at the cap', last.endsAt - first === 7000, `${(last.endsAt - first) / 1000}s of 7s`);
  const end = await closed(id);
  const said = end.announcements.map((x: any) => x.type);
  check('Going once, going twice, sold', ['going_once', 'going_twice', 'sold'].every((x) => said.includes(x)));
  check('Announced price is the final price', end.announcements[0].text.includes('$50'), end.announcements[0].text);
  check('A bid after the close is refused', (await bid(id, ben, 'manual', 9000)).reason === 'auction_ended');
  w.close();
}
part('Reserve and relisting');
{
  const id = await make({ reserveCents: 50000 }); await live(id); await bid(id, asha, 'max', 20000); await bid(id, ben, 'max', 30000);
  const a = await closed(id);
  check('Below the reserve, the item does not sell', a.state.status === 'unsold' && !a.state.reserveMet);
  const l = await until('relist suggestion', async () => (await must('GET', '/api/seller/auctions', undefined, seller.token)).find((x: any) => x.id === id && x.relist));
  check('The seller gets a relisting suggestion', l.relist.reserveCents < 50000, `reserve ${usd(50000)} to ${usd(l.relist.reserveCents)}`);
  check('Relisting creates a draft', (await must('POST', `/api/seller/auctions/${id}/relist`, {}, seller.token)).id);
}
part('Listing an item');
{
  // 1x1 PNG: enough to exercise upload, drafting and publishing
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const up = await fetch(`${BASE}/api/photos`, { method: 'POST', headers: { 'content-type': 'image/png', authorization: `Bearer ${seller.token}` }, body: png });
  const photo = ((await up.json()) as any).id;
  const d = await must('POST', '/api/ai/draft', { photoIds: [photo], hint: 'Canon AE-1 film camera' }, seller.token);
  check('The assistant returns a draft', d.draft.title && d.draft.category, `source: ${d.source}`);
  check('The price comes from similar sold items', d.price?.comps.length >= 2, d.price && `about ${usd(d.price.estimateCents)} from ${d.price.comps.length} matches`);
  const made = await must('POST', '/api/auctions', { ...d.draft, title: 'Feature test listing', photoIds: [photo], startPriceCents: 5000, reserveCents: null, durationS: 60 }, seller.token);
  await must('PUT', `/api/auctions/${made.id}`, { ...d.draft, title: 'Feature test listing, edited', photoIds: [photo], startPriceCents: 6000, reserveCents: 7000, durationS: 60 }, seller.token);
  await must('POST', `/api/auctions/${made.id}/publish`, { startsInS: 600 }, seller.token);
  const a = await get(made.id);
  check('A listing can be edited, then scheduled', a.state.status === 'scheduled' && a.title.endsWith('edited') && a.startPrice === 6000);
  check('Bids before the start are refused', (await bid(made.id, asha, 'manual', 6000)).reason === 'not_started');
  await must('POST', `/api/auctions/${made.id}/cancel`, {}, seller.token);
}
part('Payments and automation');
{
  const id = await make({}); await live(id);
  await bid(id, ben, 'max', 10000); await bid(id, asha, 'max', 20000); await bid(id, dev, 'max', 30000);
  await closed(id);
  const f = await order(id, dev, 'failed'); check("The winner's declined card is recorded", f.failureReason, f.failureReason);
  const o = await order(id, asha, 'offered'); check('The next-highest bidder gets the offer', o.amountCents === 20000, usd(o.amountCents));
  await must('POST', `/api/orders/${o.id}/decline`, {}, asha.token);
  const o2 = await order(id, ben, 'offered'); check('Declining passes it to the bidder after that', o2.amountCents === 10000, usd(o2.amountCents));
  await must('POST', `/api/orders/${o2.id}/accept`, {}, ben.token);
  await order(id, ben, 'paid'); check('Accepting the offer charges the card', true);
  const inbox = async (u: U): Promise<string[]> => (await must('GET', '/api/me/notifications', undefined, u.token)).map((n: any) => n.subject as string);
  await until('invoice', async () => (await inbox(ben)).some((x) => x.startsWith('Invoice')) && (await inbox(seller)).some((x) => x.startsWith('Payout')));
  check('Winner, failure, offer, invoice and payout messages sent', (await inbox(dev)).some((x) => x.startsWith('You won')) && (await inbox(dev)).some((x) => x.startsWith('Payment failed')) && (await inbox(ben)).some((x) => x.startsWith('You can still get')));
  if (process.env.MAILPIT_URL) {
    const m = (await (await fetch(`${process.env.MAILPIT_URL}/api/v1/messages?limit=100`)).json()) as any;
    const subjects = m.messages.map((x: any) => x.Subject as string);
    check('The emails arrived in Mailpit', ['You won', 'Payment failed', 'You can still get', 'Invoice', 'Payout'].every((p) => subjects.some((s: string) => s.startsWith(p))), `${m.total} emails`);
  }
}
part('Admin and fraud');
{
  const id = await make({ durationS: 25 }); await live(id);
  await bid(id, asha, 'manual', 1000); await bid(id, ben, 'manual', 5000); await bid(id, asha, 'max', 20000);
  const L = await must('GET', `/api/admin/auctions/${id}/ledger`, undefined, admin.token);
  await must('POST', `/api/admin/auctions/${id}/bids/${L.requests[2].id}/cancel`, {}, admin.token);
  let a = await get(id); check('Cancelling a bid restores the right price and leader', a.state.price === 5000 && a.state.leader === ben.alias, usd(a.state.price));
  const only = await make({ durationS: 15 }); await live(only); await bid(only, asha, 'manual', 1000);
  const R = await must('GET', `/api/admin/auctions/${only}/ledger`, undefined, admin.token);
  await must('POST', `/api/admin/auctions/${only}/bids/${R.requests[0].id}/cancel`, {}, admin.token);
  const e = await get(only); check('Cancelling the only bid reopens the bidding', e.state.price === null && e.state.leader === null && e.announcements[0].text.includes('open again'), e.announcements[0].text);
  try {
    await must('POST', `/api/admin/users/${ben.id}/suspend`, {}, admin.token);
    a = await get(id); check("Suspending an account removes its live bids", a.state.price === 1000 && a.state.leader === asha.alias);
    check('A suspended account cannot bid', (await bid(id, ben, 'manual', 9000)).reason === 'suspended');
  } finally { await must('POST', `/api/admin/users/${ben.id}/reinstate`, {}, admin.token); }
  const alerts = await must('GET', '/api/admin/alerts', undefined, admin.token);
  check('Fraud alerts exist and explain themselves', alerts.length && alerts.every((x: any) => x.explanation.length > 20), `${alerts.length} alerts`);
  const codes = await Promise.all([api('GET', '/api/admin/users', undefined, asha.token), api('POST', '/api/auctions', {}, asha.token), api('GET', '/api/me')]);
  check('Bidders cannot use admin or seller actions', codes.map((c) => c.status).join() === '403,403,401');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nEvery feature works');
process.exit(failed ? 1 : 0);
