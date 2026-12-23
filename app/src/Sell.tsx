import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, toCents, usePoll } from './api';
import { Photo } from './Pages';
import { useSession } from './main';

/** Shrinks photos in the browser: quicker upload, fewer AI tokens, and location data is dropped. */
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file), k = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('That photo could not be read.'))), 'image/jpeg', 0.85));
}
type Form = { title: string; description: string; category: string; condition: string; start: string; reserve: string; minutes: string; delay: string };
type Price = { startCents: number; reserveCents: number; estimateCents: number; lowCents: number; highCents: number; confidence: string; comps: { title: string; condition: string; priceCents: number; soldAt: string }[] };
const dollars = (c: number | null) => (c == null ? '' : String(c / 100));

export function Sell() {
  const { config } = useSession(), list = usePoll<any[]>('/seller/auctions', 3000);
  const blank: Form = { title: '', description: '', category: 'Other', condition: 'Good', start: '', reserve: '', minutes: String(config.defaultSeconds / 60), delay: '0' };
  const [photos, setPhotos] = useState<string[]>([]), [hint, setHint] = useState(''), [f, setF] = useState<Form>(blank), [draftId, setDraftId] = useState<string | null>(null);
  const [price, setPrice] = useState<Price | null>(null), [flaws, setFlaws] = useState<string[]>([]), [source, setSource] = useState('');
  const [busy, setBusy] = useState(''), [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (k: keyof Form) => (e: any) => setF({ ...f, [k]: e.target.value });
  const run = async (label: string, fn: () => Promise<void>) => { setBusy(label); setMsg(null); try { await fn(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } setBusy(''); };

  const upload = (files: FileList | null) => files?.length && run('Uploading photos…', async () => {
    const ids: string[] = [];
    for (const file of [...files].slice(0, 4 - photos.length)) ids.push((await api('POST', '/photos', await shrink(file).catch(() => { throw new Error(`${file.name} could not be read. Use a JPEG, PNG or WebP photo.`); }))).id);
    setPhotos((p) => [...p, ...ids]);
  });
  const usePrice = (p: Price | null) => { setPrice(p); return p ? { start: dollars(p.startCents), reserve: dollars(p.reserveCents) } : {}; };
  const draft = () => run('Looking at your photos…', async () => {
    const r = await api('POST', '/ai/draft', { photoIds: photos, hint });
    setF({ ...f, title: r.draft.title, description: r.draft.description, category: r.draft.category, condition: r.draft.condition, ...usePrice(r.price) });
    setFlaws(r.draft.visibleFlaws); setSource(r.source);
    if (r.note) setMsg({ ok: false, text: r.note });
  });
  const reprice = () => run('Checking sold items…', async () => { const r = await api('POST', '/ai/price', { title: f.title, category: f.category, condition: f.condition }); setF({ ...f, ...usePrice(r.price) }); });
  const save = (publish: boolean) => run(publish ? 'Publishing…' : 'Saving…', async () => {
    const start = toCents(f.start), reserve = f.reserve.trim() ? toCents(f.reserve) : null;
    if (start === null || (f.reserve.trim() && reserve === null)) throw new Error('Enter prices in dollars, like 120 or 120.50.');
    const body = { ...f, photoIds: photos, startPriceCents: start, reserveCents: reserve, durationS: Math.round(Number(f.minutes) * 60), aiMeta: source ? { source, estimateCents: price?.estimateCents } : null };
    const id = draftId ?? (await api('POST', '/auctions', body)).id;
    if (draftId) await api('PUT', `/auctions/${id}`, body);
    setDraftId(id);
    if (publish) { await api('POST', `/auctions/${id}/publish`, { startsInS: Math.round(Number(f.delay) * 60) }); reset(); setMsg({ ok: true, text: 'Published. It is in your listings below.' }); }
    else setMsg({ ok: true, text: 'Draft saved.' });
    list.reload();
  });
  const reset = () => { setF(blank); setPhotos([]); setHint(''); setPrice(null); setFlaws([]); setSource(''); setDraftId(null); };
  const edit = (a: any) => { reset(); setDraftId(a.id); setPhotos(a.photoIds); setF({ title: a.title, description: a.description, category: a.category, condition: a.condition, start: dollars(a.startPriceCents), reserve: dollars(a.reserveCents), minutes: String(a.durationS / 60), delay: '0' }); scrollTo({ top: 0, behavior: 'smooth' }); };
  const relist = (a: any) => run('Relisting…', async () => { const r = await api('POST', `/seller/auctions/${a.id}/relist`); const all = await api<any[]>('GET', '/seller/auctions'); edit(all.find((x) => x.id === r.id)); setMsg({ ok: true, text: 'Copied to a new draft with the suggested prices. Check it, then publish.' }); list.reload(); });

  return (
    <main className="page">
      <h1>{draftId ? 'Edit your draft' : 'Sell an item'}</h1>
      <div className="sell">
        <section className="stack">
          <div className="uploads">{photos.map((p) => <figure key={p}><Photo id={p} alt="Your item" /><button type="button" className="quiet" onClick={() => setPhotos(photos.filter((x) => x !== p))}>Remove</button></figure>)}
            {photos.length < 4 && <label className="drop">Add photos<span>Up to 4</span><input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!!busy} onChange={(e) => { upload(e.target.files); e.target.value = ''; }} /></label>}</div>
          <label>Anything the photos do not show (optional)<input value={hint} maxLength={300} onChange={(e) => setHint(e.target.value)} placeholder="Canon AE-1, shutter works, bought in 1982" /></label>
          <button disabled={!photos.length || !!busy} onClick={draft}>Draft the listing from photos</button>
          {busy && <p role="status">{busy}</p>}
          {msg && <p className={`note ${msg.ok ? 'good' : 'bad'}`} role="status">{msg.text}</p>}
          {!!flaws.length && <div className="note"><b>Wear the AI noticed</b><ul>{flaws.map((x) => <li key={x}>{x}</li>)}</ul></div>}
          {price && <div className="comps"><h2>Worth about {money(price.estimateCents)}</h2>
            <p>Similar items sold for {money(price.lowCents)} to {money(price.highCents)}, adjusted for condition. {price.confidence === 'low' ? 'Few close matches, so treat this as a rough guide.' : price.confidence === 'fair' ? 'Based on a few close matches.' : 'Based on several close matches.'}</p>
            <table><tbody>{price.comps.map((c, i) => <tr key={i}><td>{c.title}</td><td>{c.condition}</td><td>{money(c.priceCents)}</td></tr>)}</tbody></table></div>}
        </section>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); save(true); }}>
          <label>Title<input required maxLength={90} value={f.title} onChange={set('title')} /></label>
          <label>Description<textarea rows={5} maxLength={2000} value={f.description} onChange={set('description')} /></label>
          <div className="two"><label>Category<select value={f.category} onChange={set('category')}>{config.categories.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Condition<select value={f.condition} onChange={set('condition')}>{config.conditions.map((c) => <option key={c}>{c}</option>)}</select></label></div>
          <div className="two"><label>Starting price ($)<input required inputMode="decimal" value={f.start} onChange={set('start')} /></label>
            <label>Reserve ($, optional)<input inputMode="decimal" value={f.reserve} onChange={set('reserve')} /></label></div>
          <button type="button" className="link" disabled={!f.title || !!busy} onClick={reprice}>Suggest prices from sold items</button>
          <div className="two"><label>Length (minutes)<input required type="number" min={0.25} step="any" value={f.minutes} onChange={set('minutes')} /></label>
            <label>Starts in (minutes)<input required type="number" min={0} step="any" value={f.delay} onChange={set('delay')} /></label></div>
          <div className="row"><button disabled={!!busy}>Publish</button><button type="button" className="quiet" disabled={!!busy || !f.title} onClick={() => save(false)}>Save draft</button>{draftId && <button type="button" className="link" onClick={reset}>Start a new item</button>}</div>
        </form>
      </div>
      <h2>Your listings</h2>
      {!list.data?.length ? <p>Items you publish appear here.</p> : <ul className="rows">{list.data.map((a) => (
        <li key={a.id}><div>{a.status === 'draft' ? <b>{a.title}</b> : <Link to={`/auction/${a.id}`}><b>{a.title}</b></Link>}<br />
          {a.status === 'draft' ? 'Draft' : a.status === 'scheduled' ? `Starts ${new Date(a.startsAt).toLocaleString()}` : a.status === 'live' ? `Live at ${money(a.priceCents ?? a.startPriceCents)}, ${a.bidCount} bids` : a.status === 'sold' ? `Sold for ${money(a.finalPriceCents)}${a.orderStatus === 'paid' ? ', paid' : a.orderStatus === 'offered' ? ', winner did not pay, offered to the next bidder' : ', waiting for payment'}` : a.status === 'unsold' ? 'Not sold' : 'Cancelled'}
          {a.status === 'unsold' && a.relist && <><br />{a.relist.reason} Try starting at {money(a.relist.startCents)}{a.relist.reserveCents ? ` with a ${money(a.relist.reserveCents)} reserve` : ''}.</>}</div>
          {a.status === 'draft' && <button className="quiet" onClick={() => edit(a)}>Edit</button>}
          {a.status === 'unsold' && <button className="quiet" onClick={() => relist(a)}>Relist</button>}
          {a.status === 'scheduled' && <button className="quiet" onClick={() => run('Cancelling…', async () => { await api('POST', `/auctions/${a.id}/cancel`); list.reload(); })}>Cancel</button>}</li>))}</ul>}
    </main>
  );
}
