import type { Server } from 'node:http';
import pg from 'pg';
import { WebSocketServer, WebSocket } from 'ws';
import { config } from './config.ts';
import { pool } from './db.ts';

/** Offset between this process's clock and Postgres, so both instances tell the same time. */
let dbOffset = 0;
export const serverNow = () => Date.now() + dbOffset;
async function syncClock() {
  let best = Infinity;
  for (let i = 0; i < 5; i++) {
    const t0 = performance.now(), wall0 = Date.now();
    const { rows: [r] } = await pool.query('SELECT (extract(epoch FROM clock_timestamp())*1000)::float8 AS t');
    const rtt = performance.now() - t0;
    if (rtt < best) { best = rtt; dbOffset = r.t - (wall0 + rtt / 2); }
  }
}

export async function startRealtime(server: Server, snapshot: (auctionId: string) => Promise<unknown>) {
  const rooms = new Map<string, Set<WebSocket>>();
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  const send = (ws: WebSocket, m: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

  wss.on('connection', (ws) => {
    let room: string | null = null;
    let alive = true;
    const leave = () => {
      if (!room) return;
      rooms.get(room)?.delete(ws);
      if (!rooms.get(room)?.size) rooms.delete(room);
      room = null;
    };
    const beat = setInterval(() => { if (!alive) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { clearInterval(beat); leave(); });
    ws.on('message', async (raw) => {
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m?.t === 'clock') return send(ws, { t: 'clock', c: m.c, s: serverNow() });
      if (m?.t === 'join' && /^[0-9a-f-]{36}$/.test(m.auctionId)) {
        leave();
        const id: string = m.auctionId;
        room = id;
        // Join first, then read: anything that commits in between arrives as an event too,
        // and the client drops events the snapshot already covers.
        rooms.set(id, (rooms.get(id) ?? new Set()).add(ws));
        try { send(ws, { t: 'snapshot', instance: config.instance, data: await snapshot(id) }); }
        catch { ws.close(1011); }
      }
    });
  });

  const broadcast = (id: string, message: string) => rooms.get(id)?.forEach((ws) => ws.readyState === WebSocket.OPEN && ws.send(message));

  async function listen() {
    const client = new pg.Client({ connectionString: config.databaseUrl });
    let retried = false;
    const retry = () => { if (!retried) { retried = true; client.end().catch(() => {}); setTimeout(listen, 1000); } };
    client.on('error', retry);
    client.on('end', retry);
    client.on('notification', (n) => {
      const id = JSON.parse(n.payload!).auctionId;
      broadcast(id, `{"t":"event","e":${n.payload}}`);
    });
    try {
      await client.connect();
      await client.query('LISTEN auction_events');
      // Events may have been missed while disconnected, so every room reloads.
      for (const id of rooms.keys()) broadcast(id, '{"t":"resync"}');
    } catch { retry(); }
  }
  await syncClock();
  setInterval(() => syncClock().catch(() => {}), 15_000);
  await listen();
}
