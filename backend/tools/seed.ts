import { pool } from '../src/db.ts';
import { seedIfEmpty } from '../src/seed.ts';
await seedIfEmpty();
await pool.end();
