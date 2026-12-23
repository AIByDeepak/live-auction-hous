import { useCallback, useEffect, useRef, useState } from 'react';

export type User = { id: string; email: string; name: string; alias: string; role: 'seller' | 'bidder' | 'admin'; status: string; card: string | null };
export type AuctionState = {
  id: string; status: string; price: number | null; minNext: number; leader: string | null; winner: string | null; finalPrice: number | null;
  bidCount: number; hasReserve: boolean; reserveMet: boolean; startsAt: number; endsAt: number; originalEndsAt: number | null;
};

const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string | null) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } } };
let token = store.get('token');
export const setToken = (t: string | null) => { token = t; store.set('token', t); };
export const hasToken = () => !!token;
export function deviceId() {
  let d = store.get('device');
  if (!d) { d = newId(); store.set('device', d); }
  return d;
}
/** crypto.randomUUID needs HTTPS or localhost; this also works on a phone over the local network. */
export function newId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const raw = body instanceof Blob;
  let r: Response;
  try {
    r = await fetch('/api' + path, {
      method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': raw ? (body as Blob).type : 'application/json' }) },
      body: body === undefined ? undefined : raw ? (body as Blob) : JSON.stringify(body),
    });
  } catch { throw new ApiError('Cannot reach the server. Check your connection and try again.', 0); }
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(data?.error ?? 'The server is busy. Try again in a moment.', r.status);
  return data;
}

export const money = (c: number | null | undefined) =>
  c == null ? '–' : '$' + (c / 100).toLocaleString('en-US', c % 100 ? { minimumFractionDigits: 2 } : {});
export const toCents = (s: string): number | null => {
  const m = s.trim().replace(/[$,\s]/g, '').match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
};
export function duration(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`;
}

/**
 * Server time. Offsets are measured against performance.now(), a stopwatch that ignores the
 * device's clock, so a wrong or changing clock cannot move the countdown.
 */
class ServerClock {
  offset: number | null = null; rtt = Infinity;
  private samples: { rtt: number; offset: number }[] = [];
  sample(sentAt: number, serverNow: number) {
    const now = performance.now(), rtt = now - sentAt;
    this.samples = [...this.samples, { rtt, offset: serverNow - (sentAt + rtt / 2) }].slice(-8);
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.offset = best.offset; this.rtt = best.rtt;
  }
  rough(serverNow: number) { if (this.offset === null) this.offset = serverNow - performance.now(); }
  reset() { this.samples = []; }
  now() { return this.offset === null ? Date.now() : performance.now() + this.offset; }
}
export const clock = new ServerClock();

/** Dev setting: pretend this device's clock is wrong by some seconds. */
let skew = Number(store.get('skew') ?? 0) || 0;
export const getSkew = () => skew;
export const setSkew = (s: number) => { skew = s; store.set('skew', String(s)); };
export const deviceNow = () => Date.now() + skew * 1000;

export function useTick(ms = 200) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}
export function usePoll<T>(path: string | null, ms: number) {
  const [data, setData] = useState<T | null>(null), [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!path) return;
    try { setData(await api<T>('GET', path)); setError(null); } catch (e) { setError((e as Error).message); }
  }, [path]);
  useEffect(() => { setData(null); load(); const t = setInterval(load, ms); return () => clearInterval(t); }, [load, ms]);
  return { data, error, reload: load };
}

export type Room = {
  seq: number; title: string; description: string; category: string; condition: string; photoIds: string[]; seller: string; startPrice: number;
  snipeWindowS: number; snipeCapS: number; state: AuctionState;
  bids: { id: number; bidder: string; amount: number; auto: boolean; at: number }[]; announcements: { seq: number; type: string; text: string; at: number }[];
};
export function useRoom(id: string) {
  const [room, setRoom] = useState<Room | null>(null), [online, setOnline] = useState(false), [instance, setInstance] = useState(''), [missing, setMissing] = useState(false);
  const ref = useRef<Room | null>(null);
  useEffect(() => {
    let ws: WebSocket, closed = false, tries = 0, timer: any, early: any[] = [];
    ref.current = null; setRoom(null); setMissing(false);
    const put = (r: Room) => { ref.current = r; setRoom(r); };
    const join = () => { early = []; ws.send(JSON.stringify({ t: 'join', auctionId: id })); };
    const ping = () => ws.readyState === 1 && ws.send(JSON.stringify({ t: 'clock', c: performance.now() }));
    const apply = (e: any) => {
      const r = ref.current;
      if (!r) return void early.push(e); // arrived before the snapshot
      if (e.seq <= r.seq) return;
      if (e.seq > r.seq + 1 || e.type === 'bid_cancelled') return join(); // missed something: reload
      put({ ...r, seq: e.seq, state: e.state,
        bids: [...(e.bids ?? []).slice().reverse(), ...r.bids].slice(0, 50),
        announcements: e.text ? [{ seq: e.seq, type: e.type, text: e.text, at: clock.now() }, ...r.announcements].slice(0, 20) : r.announcements });
    };
    const open = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => { tries = 0; setOnline(true); clock.reset(); join(); for (let i = 0; i < 5; i++) setTimeout(ping, i * 120); };
      ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.t === 'clock') clock.sample(d.c, d.s);
        else if (d.t === 'snapshot') {
          if (!d.data) return setMissing(true);
          clock.rough(d.data.serverNow); setInstance(d.instance); put(d.data);
          const queued = early; early = []; queued.forEach(apply);
        } else if (d.t === 'event') apply(d.e);
        else if (d.t === 'resync') join();
      };
      ws.onclose = () => { setOnline(false); if (!closed) timer = setTimeout(open, Math.min(5000, 300 * 2 ** tries++) * (0.5 + Math.random())); };
    };
    open();
    const every = setInterval(ping, 5000);
    const wake = () => { if (!document.hidden) { clock.reset(); ping(); } };
    document.addEventListener('visibilitychange', wake);
    return () => { closed = true; clearTimeout(timer); clearInterval(every); document.removeEventListener('visibilitychange', wake); ws.close(); };
  }, [id]);
  return { room, online, instance, missing };
}
