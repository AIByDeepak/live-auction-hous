/**
 * Prepares the failed-payment part of the demo: Dev wins an auction, his card is declined,
 * and Asha is left with an open offer on her account page.
 *   docker compose run --rm tools demo
 */
import { randomUUID } from 'node:crypto';
import { must, sleep, usd } from './client.ts';

const login = async (n: string) => (await must('POST', '/api/auth/login', { email: `${n}@demo.test`, password: 'demo1234' })).token as string;
const [asha, dev] = await Promise.all([login('asha'), login('declined')]);
const { id } = await must('POST', '/api/dev/auction', { fromCatalog: true, title: 'Demo', startPriceCents: 1000, durationS: 8, snipeWindowS: 0, snipeCapS: 0 });
const get = () => must('GET', `/api/auctions/${id}`);
const bid = (token: string, amount: number) => must('POST', `/api/auctions/${id}/bids`, { clientBidId: randomUUID(), kind: 'max', amount }, token);

let a = await get();
while (a.state.status === 'scheduled') { await sleep(200); a = await get(); }
const start = a.startPrice as number;
const first = await bid(asha, Math.round((start * 1.5) / 500) * 500), second = await bid(dev, start * 2);
if (!first.accepted || !second.leading) throw new Error('The demo bids were not accepted. Run the command again.');
console.log(`${a.title}: Asha bid, then Dev outbid her. Waiting for the auction to end…`);
for (let i = 0; i < 60; i++) {
  await sleep(500);
  const offer = (await must('GET', '/api/me/orders', undefined, asha)).find((o: any) => o.auctionId === id && o.status === 'offered');
  if (offer) {
    console.log(`Dev's card was declined. Asha can now buy it for ${usd(offer.amountCents)} until ${new Date(offer.offerExpiresAt).toLocaleTimeString('en-GB', { timeZone: process.env.TZ || 'UTC' })} ${process.env.TZ || 'UTC'}.`);
    console.log('Ready. Sign in as Asha and open her account page to see the offer.');
    process.exit(0);
  }
}
console.log('No offer appeared. Check that the automation container is running: docker compose ps');
process.exit(1);
