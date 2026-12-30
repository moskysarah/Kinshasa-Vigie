import pg from 'pg';
import { config } from './config.js';
pg.types.setTypeParser(20, Number);           // bigint
pg.types.setTypeParser(1700, Number);         // numeric
pg.types.setTypeParser(1082, v => v);         // date : garder AAAA-MM-JJ
export const pool = new pg.Pool({ connectionString: config.db, options: '-c timezone=Africa/Kinshasa' });
export type Db = pg.Pool | pg.PoolClient;
export const q = async <T = any>(sql: string, p: unknown[] = [], db: Db = pool): Promise<T[]> => (await db.query(sql, p)).rows as T[];
export const un = async <T = any>(sql: string, p: unknown[] = [], db: Db = pool): Promise<T | undefined> => (await q<T>(sql, p, db))[0];
export async function tx<T>(f: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await f(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}
