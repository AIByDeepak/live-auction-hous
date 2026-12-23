import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

export const BASE = process.env.BASE_URL || 'http://localhost:8080';
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
export const usd = (c: number | null) => (c === null ? 'none' : `$${(c / 100).toFixed(2)}`);

export async function api(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; instance: string; data: any }> {
  const r = await fetch(BASE + path, {
    method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  return { status: r.status, instance: r.headers.get('x-instance') ?? '?', data: await r.json().catch(() => null) };
}
export async function must(method: string, path: string, body?: unknown, token?: string) {
  const r = await api(method, path, body, token);
  if (r.status >= 400) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
export const adminToken = async () => (await must('POST', '/api/auth/login', { email: 'admin@demo.test', password: 'demo1234' })).token as string;

export type Sent = { clientBidId: string; bidderId: string; kind: 'manual' | 'max'; amount: number; response: any; instance: string; ms: number; attempts: number };

/** Sends a bid and keeps retrying with the same id until the server gives a definite answer. */
export async function sendBid(auctionId: string, bot: { id: string; token: string }, kind: 'manual' | 'max', amount: number): Promise<Sent> {
  const clientBidId = randomUUID(), t0 = performance.now();
  for (let attempts = 1; ; attempts++) {
    try {
      const r = await api('POST', `/api/auctions/${auctionId}/bids`, { clientBidId, kind, amount }, bot.token);
      if (r.status < 500) return { clientBidId, bidderId: bot.id, kind, amount, response: r.data, instance: r.instance, ms: performance.now() - t0, attempts };
    } catch { /* connection lost: the bid may or may not have landed, so ask again with the same id */ }
    if (attempts >= 20) throw new Error('bid never got an answer');
    await sleep(150 * attempts);
  }
}
/** Follows one auction over WebSocket, reconnecting when needed. */
export class Watcher {
  state: any = null; instance = '?'; reconnects = 0; seq = 0; seqs: number[] = [];
  private ws?: WebSocket; private closed = false; private id: string;
  constructor(id: string) { this.id = id; this.open(); }
  private open() {
    const ws = (this.ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws'));
    ws.on('open', () => ws.send(JSON.stringify({ t: 'join', auctionId: this.id })));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'snapshot') { this.instance = m.instance; if (m.data.seq >= this.seq) { this.seq = m.data.seq; this.state = m.data.state; } }
      else if (m.t === 'event' && m.e.seq > this.seq) { this.seqs.push(m.e.seq); this.seq = m.e.seq; this.state = m.e.state; }
      else if (m.t === 'resync') ws.send(JSON.stringify({ t: 'join', auctionId: this.id }));
    });
    ws.on('error', () => {});
    ws.on('close', () => { if (!this.closed) { this.reconnects++; setTimeout(() => this.open(), 300 + Math.random() * 500); } });
  }
  get done() { return this.state && ['sold', 'unsold', 'cancelled'].includes(this.state.status); }
  close() { this.closed = true; this.ws?.close(); }
}
