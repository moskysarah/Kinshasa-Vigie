import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pool, q, tx } from './db.js';
export async function migrer() {
  await q('CREATE TABLE IF NOT EXISTS migrations(nom text PRIMARY KEY, le timestamptz DEFAULT now())');
  const faites = new Set((await q('SELECT nom FROM migrations')).map(r => r.nom));
  const dir = path.resolve(import.meta.dirname, '../migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (faites.has(f)) continue;
    await tx(async c => { await c.query(fs.readFileSync(path.join(dir, f), 'utf8')); await c.query('INSERT INTO migrations(nom) VALUES($1)', [f]); });
    console.log('Migration appliquée :', f);
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) migrer().then(() => pool.end()).catch(e => { console.error(e); process.exit(1); });
