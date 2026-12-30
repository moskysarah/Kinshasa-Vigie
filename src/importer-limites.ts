// Usage : npm run limites:importer -- communes.geojson nom
// Importe les limites communales officielles (EPSG:4326) ; le 2e argument est la propriété contenant le nom.
import fs from 'node:fs';
import { pool, tx, un } from './db.js';
const [f, prop = 'nom'] = process.argv.slice(2); if (!f) { console.error('Fichier GeoJSON attendu'); process.exit(1); }
const g = JSON.parse(fs.readFileSync(f, 'utf8'));
await tx(async c => { for (const e of g.features) {
  const r = await un(`UPDATE communes SET limites=x.g, centre=ST_PointOnSurface(x.g), position_approximative=false FROM (SELECT ST_Multi(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1),4326))) g) x WHERE lower(nom)=lower($2) RETURNING nom`, [JSON.stringify(e.geometry), String(e.properties?.[prop] ?? '')], c);
  console.log(r ? `Importée : ${r.nom}` : `Ignorée (nom inconnu) : ${e.properties?.[prop]}`);
} }); await pool.end();
