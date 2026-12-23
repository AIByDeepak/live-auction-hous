import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, usePoll } from './api';

const TABS = ['Fraud alerts', 'Auctions and bids', 'Accounts'] as const;
export function Admin() {
  const [tab, setTab] = useState<(typeof TABS)[number]>('Fraud alerts'), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null), [open, setOpen] = useState<string | null>(null);
  const alerts = usePoll<any[]>(tab === 'Fraud alerts' ? '/admin/alerts' : null, 5000), auctions = usePoll<any[]>(tab === 'Auctions and bids' ? '/admin/auctions' : null, 3000);
  const users = usePoll<any[]>(tab === 'Accounts' ? '/admin/users' : null, 5000), ledger = usePoll<any>(tab === 'Auctions and bids' && open ? `/admin/auctions/${open}/ledger` : null, 2000);
  const act = async (fn: () => Promise<any>, done: (r: any) => string) => { setMsg(null); try { setMsg({ ok: true, text: done(await fn()) }); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } alerts.reload(); auctions.reload(); users.reload(); ledger.reload(); };
  const suspend = (id: string, name: string) => confirm(`Suspend ${name}? Their bids in live auctions are cancelled and prices are worked out again.`) &&
    act(() => api('POST', `/admin/users/${id}/suspend`), (r) => `${name} is suspended. Bids cancelled in ${r.bidsCancelledIn} live auctions, ${r.auctionsCancelled} of their own auctions cancelled.`);
  const mark = (id: string, status: string) => act(() => api('POST', `/admin/alerts/${id}`, { status }), () => (status === 'dismissed' ? 'Alert dismissed.' : 'Marked as fraud.'));
  return (
    <main className="page">
      <h1>Admin</h1>
      <div className="tabs" role="tablist">{TABS.map((t) => <button key={t} role="tab" aria-selected={t === tab} onClick={() => { setTab(t); setMsg(null); }}>{t}</button>)}</div>
      {msg && <p className={`note ${msg.ok ? 'good' : 'bad'}`} role="status">{msg.text}</p>}

      {tab === 'Fraud alerts' && <>
        <div className="head"><p>These accounts may be bidding for a seller to push prices up. An alert is a reason to look, not proof.</p>
          <button className="quiet" onClick={() => act(() => api('POST', '/admin/fraud-scan'), (r) => (r.alerts === null ? 'A scan is already running.' : `Scan finished. ${r.alerts} suspicious pairs.`))}>Scan now</button></div>
        {!alerts.data ? <p>Loading…</p> : !alerts.data.length ? <p>No suspicious bidding found.</p> : <ul className="alerts">{alerts.data.map((a) => (
          <li key={a.id} className={a.status}>
            <div className="score"><b>{Math.round(a.score * 100)}</b><span>suspicion out of 100</span></div>
            <div><h3>{a.bidder_name} bidding for {a.seller_name}</h3>
              <p>{a.explanation}</p>
              <details><summary>Evidence</summary><ul className="signals">{a.signals.map((s: any) => <li key={s.key}><meter min={0} max={0.45} value={s.weight * s.value} /> {s.label}</li>)}</ul>
                <p>Auctions: {a.auctions?.map((x: any, i: number) => <span key={x.id}>{i > 0 && ', '}<Link to={`/auction/${x.id}`}>{x.title}</Link></span>)}</p></details>
              <div className="row">{a.status === 'open' ? <><button className="quiet" onClick={() => mark(a.id, 'dismissed')}>Dismiss</button><button className="quiet" onClick={() => mark(a.id, 'confirmed')}>Mark as fraud</button></> : <span>{a.status === 'dismissed' ? 'Dismissed' : 'Marked as fraud'}</span>}
                {a.bidder_status === 'active' ? <button className="danger" onClick={() => suspend(a.bidder_id, a.bidder_name)}>Suspend bidder</button> : <span>Bidder suspended</span>}
                {a.seller_status === 'active' ? <button className="danger" onClick={() => suspend(a.seller_id, a.seller_name)}>Suspend seller</button> : <span>Seller suspended</span>}</div>
            </div></li>))}</ul>}
      </>}

      {tab === 'Auctions and bids' && <ul className="rows">{auctions.data?.map((a) => (
        <li key={a.id} className="col"><div className="head"><div><Link to={`/auction/${a.id}`}><b>{a.title}</b></Link><br />{a.status}, {money(a.priceCents)}, {a.bidCount} bids, sold by {a.seller}</div>
          <div className="row"><button className="quiet" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Hide bids' : 'Review bids'}</button>
            {['live', 'scheduled'].includes(a.status) && <button className="danger" onClick={() => confirm(`Cancel "${a.title}"?`) && act(() => api('POST', `/auctions/${a.id}/cancel`), () => 'Auction cancelled.')}>Cancel auction</button>}</div></div>
          {open === a.id && (!ledger.data ? <p>Loading bids…</p> : !ledger.data.requests.length ? <p>No bids.</p> : <div className="scroll"><table>
            <thead><tr><th>Order</th><th>Bidder</th><th>Type</th><th>Amount</th><th>Result</th><th>Server</th><th /></tr></thead>
            <tbody>{ledger.data.requests.slice(-100).reverse().map((r: any) => <tr key={r.id} className={r.cancelledAt ? 'gone' : ''}><td>{r.seq}</td><td>{r.bidder}</td><td>{r.kind === 'max' ? 'Maximum' : 'Bid'}</td><td>{money(r.amount)}</td>
              <td>{r.cancelledAt ? 'Cancelled' : r.accepted ? 'Accepted' : `Refused, ${r.reason.replaceAll('_', ' ')}`}</td><td>{r.instance}</td>
              <td>{r.accepted && !r.cancelledAt && a.status === 'live' && <button className="link" onClick={() => act(() => api('POST', `/admin/auctions/${a.id}/bids/${r.id}/cancel`), () => 'Bid cancelled and the price worked out again.')}>Cancel bid</button>}</td></tr>)}</tbody></table></div>)}
        </li>))}</ul>}

      {tab === 'Accounts' && <div className="scroll"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Auctions entered</th><th>Status</th><th /></tr></thead>
        <tbody>{users.data?.map((u) => <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>{u.role}</td><td>{u.auctionsBid}</td><td>{u.status}</td>
          <td>{u.status === 'active' ? <button className="link" onClick={() => suspend(u.id, u.name)}>Suspend</button> : <button className="link" onClick={() => act(() => api('POST', `/admin/users/${u.id}/reinstate`), () => `${u.name} can bid and sell again.`)}>Reinstate</button>}</td></tr>)}</tbody></table></div>}
    </main>
  );
}
