// Usage : npm run admin:creer -- identifiant "Nom complet"
import { pool, q, un } from './db.js';
import { hacher, motDePasseTemporaire } from './crypto.js';
import { migrer } from './migrate.js';
const [id, nom] = process.argv.slice(2);
if (!/^[a-z0-9._-]{4,60}$/.test(id ?? '') || !nom) { console.error('Usage : npm run admin:creer -- identifiant "Nom complet"'); process.exit(1); }
await migrer();
if (await un('SELECT 1 FROM utilisateurs WHERE identifiant=$1', [id])) { console.error('Identifiant déjà utilisé'); process.exit(1); }
const m = motDePasseTemporaire();
await q("INSERT INTO utilisateurs(identifiant,nom,mdp_hash,role) VALUES($1,$2,$3,'admin')", [id, nom, await hacher(m)]);
console.log(`Compte créé. Mot de passe temporaire, à changer à la première connexion : ${m}`); await pool.end();
