import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, clock, deviceId, duration, money, usePoll, useTick, type AuctionState } from './api';
import { useSession } from './main';

export const Photo = ({ id, alt }: { id?: string; alt: string }) => id ? <img src={`/api/photos/${id}`} alt={alt} loading="lazy" /> : <div className="nophoto">No photo</div>;
type Card = AuctionState & { title: string; category: string; photoIds: string[]; seller: string; startPrice: number };

export function Browse() {
  const { config } = useSession(), go = useNavigate();
  const { data, error, reload } = usePoll<{ serverNow: number; auctions: Card[] }>('/auctions', 3000);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState('');
  useEffect(() => { if (data) clock.rough(data.serverNow); }, [data]);
  useTick(500);
  const list = data?.auctions ?? [], group = (...s: string[]) => list.filter((a) => s.includes(a.status));
  const demo = async () => {
    setBusy(true); setFailed('');
    try { go(`/auction/${(await api('POST', '/dev/auction', { fromCatalog: true, title: 'Demo', startPriceCents: 1000, durationS: config.defaultSeconds })).id}`); }
    catch (e) { setFailed((e as Error).message); setBusy(false); reload(); }
  };
  const Lots = ({ items }: { items: Card[] }) => (
    <ul className="lots">{items.map((a) => (
      <li key={a.id}><Link to={`/auction/${a.id}`}>
        <Photo id={a.photoIds[0]} alt="" />
        <div className="lot">
          <h3>{a.title}</h3>
          <p className="amount">{money(a.finalPrice ?? a.price ?? a.startPrice)}</p>
          <p>{a.status === 'live' ? <>{a.bidCount} {a.bidCount === 1 ? 'bid' : 'bids'}, <b>{duration(a.endsAt - clock.now())} left</b></>
            : a.status === 'scheduled' ? <>Starts in {duration(a.startsAt - clock.now())}</> : a.status === 'sold' ? `Sold to ${a.winner}` : 'Not sold'}</p>
        </div>
      </Link></li>))}</ul>);
  return (
    <main className="page">
      <div className="head"><h1>{group('live').length ? `${group('live').length} ${group('live').length === 1 ? 'auction' : 'auctions'} live now` : 'Auctions'}</h1>
        {config.devTools && <button className="quiet" disabled={busy} onClick={demo}>Start a {Math.round(config.defaultSeconds / 60 * 10) / 10}-minute demo auction</button>}</div>
      {(error || failed) && <p className="note bad">{error || failed}</p>}
      {!data ? <p>Loading auctions…</p> : <>
        {group('live').length ? <Lots items={group('live')} /> : <p>Nothing is live right now.{config.devTools && ' Start a demo auction to try bidding.'}</p>}
        {!!group('scheduled').length && <><h2>Coming up</h2><Lots items={group('scheduled')} /></>}
        {!!group('sold', 'unsold').length && <><h2>Finished today</h2><Lots items={group('sold', 'unsold')} /></>}
      </>}
    </main>
  );
}

const DEMO = [['asha@demo.test', 'Asha, bidder'], ['ben@demo.test', 'Ben, bidder'], ['declined@demo.test', 'Dev, bidder whose card is declined'], ['seller@demo.test', 'Meera, seller'], ['admin@demo.test', 'House admin']];
export function SignIn() {
  const { signIn, config } = useSession(), go = useNavigate();
  const [join, setJoin] = useState(false), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const send = async (path: string, body: any) => {
    setBusy(true); setError('');
    try { const r = await api('POST', path, body); signIn(r.token, r.user); go(r.user.role === 'admin' ? '/admin' : r.user.role === 'seller' ? '/sell' : '/'); }
    catch (e) { setError((e as Error).message); setBusy(false); }
  };
  return (
    <main className="page narrow">
      <h1>{join ? 'Create an account' : 'Sign in'}</h1>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)); send(join ? '/auth/register' : '/auth/login', { ...f, deviceId: deviceId() }); }}>
        {join && <label>Name<input name="name" required maxLength={80} autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={8} autoComplete={join ? 'new-password' : 'current-password'} /></label>
        {join && <label>I want to<select name="role"><option value="bidder">Bid on items</option><option value="seller">Sell items</option></select></label>}
        {error && <p className="note bad" role="alert">{error}</p>}
        <button disabled={busy}>{join ? 'Create account' : 'Sign in'}</button>
        <button type="button" className="link" onClick={() => { setJoin(!join); setError(''); }}>{join ? 'I already have an account' : 'Create an account instead'}</button>
      </form>
      {config.devTools && <><h2>Demo accounts</h2><div className="stack">{DEMO.map(([email, label]) => <button key={email} className="quiet" disabled={busy} onClick={() => send('/auth/login', { email, password: 'demo1234' })}>{label}</button>)}</div></>}
    </main>
  );
}

const ORDER: Record<string, string> = { charging: 'Charging your card', offered: 'Offered to you', paid: 'Paid', failed: 'Payment failed', declined: 'You declined', expired: 'Offer expired', cancelled: 'Cancelled' };
export function Account() {
  const { user, config, refresh, signOut } = useSession(), go = useNavigate(), [params, setParams] = useSearchParams();
  const orders = usePoll<any[]>('/me/orders', 3000), notes = usePoll<any[]>('/me/notifications', 5000);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const act = async (fn: () => Promise<any>, done?: string) => { setMsg(null); try { await fn(); if (done) setMsg({ ok: true, text: done }); await refresh(); orders.reload(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  const session = params.get('card_session');
  useEffect(() => { if (session) { setParams({}, { replace: true }); act(() => api('POST', '/cards/confirm', { sessionId: session }), 'Card saved.'); } }, [session]);
  return (
    <main className="page">
      <div className="head"><h1>{user!.name}</h1><button className="quiet" onClick={() => { signOut(); go('/'); }}>Sign out</button></div>
      {msg && <p className={`note ${msg.ok ? 'good' : 'bad'}`} role="status">{msg.text}</p>}
      {user!.role === 'bidder' && <>
        <p>In auction rooms you appear as <b>{user!.alias}</b>.</p>
        <h2>Card for winning bids</h2>
        <p>{user!.card ? `Saved: ${user!.card}.` : 'No card saved. You need one before you can bid.'}</p>
        {config.payments === 'stripe-test'
          ? <button onClick={() => act(async () => { location.href = (await api('POST', '/cards/setup')).url; })}>{user!.card ? 'Change card' : 'Save a card'} with Stripe test mode</button>
          : <div className="row"><button className="quiet" onClick={() => act(() => api('POST', '/cards/simulated', { outcome: 'ok' }), 'Card saved.')}>Use a test card that works</button>
              <button className="quiet" onClick={() => act(() => api('POST', '/cards/simulated', { outcome: 'decline' }), 'Card saved.')}>Use a test card that is declined</button></div>}
        <h2>Purchases and offers</h2>
        {!orders.data?.length ? <p>Items you win appear here.</p> : <ul className="rows">{orders.data.map((o) => (
          <li key={o.id}><div><Link to={`/auction/${o.auctionId}`}><b>{o.title}</b></Link><br />{money(o.amountCents)}. {ORDER[o.status]}.{o.failureReason && ` ${o.failureReason}`}
            {o.status === 'offered' && <> The winner's payment failed, so you can have it until {new Date(o.offerExpiresAt).toLocaleTimeString()}.</>}</div>
            {o.status === 'offered' && <div className="row"><button onClick={() => act(() => api('POST', `/orders/${o.id}/accept`), 'Accepted. Charging your card.')}>Buy for {money(o.amountCents)}</button><button className="quiet" onClick={() => act(() => api('POST', `/orders/${o.id}/decline`), 'Declined.')}>Decline</button></div>}
          </li>))}</ul>}
      </>}
      <h2>Messages</h2>
      {!notes.data?.length ? <p>Nothing yet. Emails are also delivered to the local mailbox.</p> : <ul className="rows">{notes.data.map((n) => <li key={n.id}><details><summary>{n.subject}</summary><p className="pre">{n.body}</p></details></li>)}</ul>}
    </main>
  );
}
