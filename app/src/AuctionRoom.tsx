import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, clock, deviceNow, duration, getSkew, money, newId, setSkew, toCents, useRoom, useTick } from './api';
import { Photo } from './Pages';
import { useSession } from './main';

const WHY: Record<string, string> = {
  below_minimum: 'Someone bid first and the price moved. Check the new minimum and bid again.', already_leading: 'You are already the highest bidder. To go higher, set a bigger maximum.',
  max_not_higher: 'Your new maximum must be higher than your current one.', auction_ended: 'The auction closed before this bid arrived.', not_started: 'Bidding has not opened yet.',
  suspended: 'This account is suspended and cannot bid.', no_card: 'Save a card on your account page before you bid.', own_item: 'You cannot bid on your own item.', not_a_bidder: 'Sign in as a bidder to bid.',
};

export function AuctionRoom() {
  const { id } = useParams(), { user, config } = useSession();
  const { room, online, instance, missing } = useRoom(id!);
  const [amount, setAmount] = useState(''), [max, setMax] = useState(''), [myMax, setMyMax] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [busy, setBusy] = useState(false), [voice, setVoice] = useState(false);
  const wasIn = useRef(false), spoken = useRef(0);
  useTick(200);
  const s = room?.state, leading = !!user && s?.leader === user.alias;

  useEffect(() => { setMyMax(null); wasIn.current = false; if (user?.role === 'bidder') api('GET', `/auctions/${id}`).then((r) => setMyMax(r.myMax)).catch(() => {}); }, [id, user?.id]);
  if (leading || room?.bids.some((b) => b.bidder === user?.alias)) wasIn.current = true;
  else if (room?.announcements[0]?.type === 'bid_cancelled') wasIn.current = false; // the house removed this person's bid
  useEffect(() => { if (!leading) setMsg((m) => (m?.ok ? null : m)); }, [leading]); // "You lead" must not outlive the lead
  const latest = room?.announcements[0];
  useEffect(() => {
    if (!latest || latest.seq <= spoken.current) return;
    const first = spoken.current === 0; spoken.current = latest.seq;
    if (voice && !first && 'speechSynthesis' in window) { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(latest.text)); }
  }, [latest?.seq, voice]);

  if (missing) return <main className="page"><h1>This auction does not exist</h1><Link to="/">See the auctions</Link></main>;
  if (!room || !s) return <main className="page"><p>{online ? 'Joining the room…' : 'Connecting…'}</p></main>;

  const bid = async (kind: 'manual' | 'max', cents: number | null) => {
    if (cents === null) return setMsg({ ok: false, text: 'Enter an amount in dollars, like 120 or 120.50.' });
    setBusy(true); setMsg(null);
    const clientBidId = newId(); // the same id is reused on retry, so a bid can never land twice
    for (let i = 0; ; i++) {
      try {
        const r = await api('POST', `/auctions/${id}/bids`, { clientBidId, kind, amount: cents });
        if (!r.accepted) setMsg({ ok: false, text: WHY[r.reason] ?? 'That bid was not accepted.' });
        else {
          if (r.leading) setMyMax(cents);
          setAmount(''); setMax('');
          setMsg(r.leading ? { ok: true, text: kind === 'max' ? `Maximum set to ${money(cents)}. We will bid for you up to that.` : `You lead at ${money(r.price)}.` } : { ok: false, text: `Outbid straight away: another bidder's maximum is higher. The price is now ${money(r.price)}.` });
        }
        break;
      } catch (e: any) {
        if (i < 5 && (e.status === 0 || e.status >= 500)) { await new Promise((ok) => setTimeout(ok, 300 * (i + 1))); continue; }
        setMsg({ ok: false, text: e.message }); break;
      }
    }
    setBusy(false);
  };

  const left = s.endsAt - clock.now(), live = s.status === 'live', over = ['sold', 'unsold', 'cancelled'].includes(s.status);
  const mood = over ? (s.winner && s.winner === user?.alias ? 'lead' : '') : leading ? 'lead' : wasIn.current ? 'out' : '';
  const headline = s.status === 'sold' ? (s.winner === user?.alias ? 'You won' : `Sold to ${s.winner}`) : s.status === 'unsold' ? 'Not sold' : s.status === 'cancelled' ? 'Cancelled'
    : s.status === 'scheduled' ? 'Opens at' : leading ? 'You are winning' : wasIn.current ? 'You have been outbid' : s.leader ? `${s.leader} leads` : 'No bids yet';
  return (
    <main className="page room">
      <section className="item">
        <Photo id={room.photoIds[0]} alt={room.title} />
        {room.photoIds.length > 1 && <div className="thumbs">{room.photoIds.slice(1).map((p) => <a key={p} href={`/api/photos/${p}`} target="_blank" rel="noreferrer"><Photo id={p} alt="More of this item" /></a>)}</div>}
        <h1>{room.title}</h1>
        {room.description && <p>{room.description}</p>}
        <dl><dt>Seller</dt><dd>{room.seller}</dd><dt>Condition</dt><dd>{room.condition}</dd><dt>Category</dt><dd>{room.category}</dd>
          <dt>Reserve</dt><dd>{!s.hasReserve ? 'None' : s.reserveMet ? 'Met' : 'Not met yet'}</dd>
          <dt>Late bids</dt><dd>A bid in the last {room.snipeWindowS} seconds keeps the auction open for {room.snipeWindowS} more, up to {duration(room.snipeCapS * 1000)} extra in total.</dd></dl>
      </section>

      <section className="floor">
        <div className={`paddle ${mood}`}>
          <p className="who" aria-live="polite">{headline}</p>
          <p className="price">{money(s.finalPrice ?? s.price ?? room.startPrice)}</p>
          <p className={`time ${live && left < 10_000 ? 'hot' : ''}`}>{live ? <>{duration(left)} <span>left</span></> : s.status === 'scheduled' ? <>{duration(s.startsAt - clock.now())} <span>until bidding opens</span></> : <span>Bidding has closed</span>}</p>
        </div>
        <div className="handle" aria-hidden />

        <div className="says"><p aria-live="polite">{latest?.text ?? 'The auctioneer is waiting for the first bid.'}</p>
          <button className="link" aria-pressed={voice} onClick={() => setVoice(!voice)}>{voice ? 'Mute the auctioneer' : 'Hear the auctioneer'}</button></div>

        {live && (!user ? <p className="note"><Link to="/sign-in">Sign in</Link> to bid.</p>
          : user.role !== 'bidder' ? <p className="note">You are watching. Only bidder accounts can bid.</p>
          : config.requireCard && !user.card ? <p className="note"><Link to="/account">Save a card</Link> before you bid. It is charged only if you win.</p>
          : <div className="bids">
              {!leading && <form onSubmit={(e) => { e.preventDefault(); bid('manual', amount ? toCents(amount) : s.minNext); }}>
                <label>Your bid<input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={(s.minNext / 100).toString()} /></label>
                <button disabled={busy}>Bid {amount && toCents(amount) !== null ? money(toCents(amount)) : money(s.minNext)}</button></form>}
              <form onSubmit={(e) => { e.preventDefault(); bid('max', toCents(max)); }}>
                <label>{leading ? 'Raise your maximum' : 'Or set a maximum and let us bid for you'}<input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder={leading && myMax ? `Now ${money(myMax)}` : `${money(s.minNext)} or more`} /></label>
                <button className="quiet" disabled={busy || !max}>Set maximum</button></form>
              {leading && myMax !== null && <p>Your maximum is {money(myMax)}. Only you can see it.</p>}
            </div>)}
        {msg && <p className={`note ${msg.ok ? 'good' : 'bad'}`} role="status">{msg.text}</p>}

        <h2>Bid history</h2>
        {!room.bids.length ? <p>No bids yet.</p> : <ol className="history">{room.bids.slice(0, 12).map((b) => <li key={b.id} className={b.bidder === user?.alias ? 'mine' : ''}><b>{money(b.amount)}</b><span>{b.bidder}{b.bidder === user?.alias && ' (you)'}{b.auto && ', automatic'}</span><time>{new Date(b.at).toLocaleTimeString()}</time></li>)}</ol>}
        <p className="small">{online ? `Live from ${instance}` : 'Connection lost. Reconnecting…'}</p>
        {config.devTools && <ClockPanel endsAt={live ? s.endsAt : s.status === 'scheduled' ? s.startsAt : null} />}
      </section>
    </main>
  );
}

function ClockPanel({ endsAt }: { endsAt: number | null }) {
  const [skew, set] = useState(getSkew());
  const change = (n: number) => { setSkew(n); set(n); };
  return (
    <details className="dev"><summary>Developer: wrong device clock</summary>
      <label>Shift this device's clock by (seconds)<input type="number" value={skew} step={30} onChange={(e) => change(Number(e.target.value) || 0)} /></label>
      <div className="row"><button className="quiet" onClick={() => change(120)}>2 minutes fast</button><button className="quiet" onClick={() => change(-120)}>2 minutes slow</button><button className="quiet" onClick={() => change(0)}>Reset</button></div>
      <dl><dt>Device clock</dt><dd>{new Date(deviceNow()).toLocaleTimeString()}</dd><dt>Server clock</dt><dd>{new Date(clock.now()).toLocaleTimeString()}</dd>
        {endsAt && <><dt>Countdown if we trusted the device</dt><dd className={skew ? 'wrong' : ''}>{duration(endsAt - deviceNow())}</dd><dt>Countdown we show</dt><dd>{duration(endsAt - clock.now())}</dd></>}</dl>
    </details>
  );
}
