import pg from 'pg';
import { config } from './config.ts';

pg.types.setTypeParser(20, Number); // bigint cents fit safely in a JS number
export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 20 });
pool.on('error', (e) => console.error('idle db connection failed:', e.message));

export type Client = pg.PoolClient;
export type Row = Record<string, any>;

export const q = async (sql: string, params: unknown[] = []): Promise<Row[]> =>
  (await pool.query(sql, params)).rows;
export const one = async (sql: string, params: unknown[] = []): Promise<Row | undefined> =>
  (await q(sql, params))[0];

export async function tx<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch((err) => { broken = err; });
    throw e;
  } finally {
    c.release(broken);
  }
}
