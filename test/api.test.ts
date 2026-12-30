// Nécessite une base dédiée (vidée à chaque exécution) : TEST_DATABASE_URL, dont le nom doit contenir "test".
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import sharp from 'sharp';
const url = process.env.TEST_DATABASE_URL; if (!url || !new URL(url).pathname.includes('test')) throw new Error('TEST_DATABASE_URL (base de test) requis');
Object.assign(process.env, { DATABASE_URL: url, APP_KEY: randomBytes(32).toString('hex'), MFA_ROLES: 'police', UPLOAD_DIR: '/tmp/kv-test-uploads', NODE_ENV: 'test' });
const { pool, q, un } = await import('../src/db.js'); const { migrer } = await import('../src/migrate.js'); const { creerApp } = await import('../src/app.js');
const { hacher, codeTotp } = await import('../src/crypto.js'); const { controlerRetards } = await import('../src/taches.js');
let srv: Server, base = ''; const MDP = 'mot-de-passe-test-1'; const ck: Record<string, string> = {};
const api = async (qui: string | null, m: string, p: string, b?: any, h: Record<string, string> = {}) => {
  const form = b instanceof FormData;
  const r = await fetch(base + p, { method: m, headers: { 'x-kv': '1', ...(qui ? { cookie: ck[qui] ?? '' } : {}), ...(b && !form ? { 'content-type': 'application/json' } : {}), ...h }, body: form ? b : b ? JSON.stringify(b) : undefined });
  const t = r.headers.get('content-type') ?? ''; return { s: r.status, r, d: t.includes('json') ? await r.json() as any : Buffer.from(await r.arrayBuffer()) };
};
const entrer = async (id: string) => { const x = await api(null, 'POST', '/api/auth/connexion', { identifiant: id, motDePasse: MDP }); assert.equal(x.s, 200); ck[id] = x.r.headers.get('set-cookie')!.split(';')[0]; return x.d; };
const signaler = async (cat: string, quartier: number, photo?: Buffer, gravite = 3) => { const f = new FormData(); for (const [k, v] of Object.entries({ titre: 'Problème de test ' + cat, description: 'Description suffisamment longue', categorie: cat, quartier_id: quartier, gravite, lat: -4.31, lon: 15.3 })) f.set(k, String(v)); if (photo) f.append('photos', new Blob([new Uint8Array(photo)]), 'p.jpg'); return api(null, 'POST', '/api/public/signalements', f); };
let q1: any, q2: any, qAutre: any;
before(async () => {
  await q('DROP SCHEMA public CASCADE'); await q('CREATE SCHEMA public'); await migrer();
  const go = await un("SELECT id FROM communes WHERE nom='Gombe'"), li = await un("SELECT id FROM communes WHERE nom='Limete'");
  [q1, q2] = await q('SELECT * FROM quartiers WHERE commune_id=$1 ORDER BY id', [go.id]); qAutre = await un('SELECT * FROM quartiers WHERE commune_id=$1', [li.id]);
  const h = await hacher(MDP);
  for (const [i, r, c, k, chg] of [['admin1', 'admin', null, null, false], ['gouv', 'gouverneur', null, null, false], ['bg.gombe', 'bourgmestre', go.id, null, false], ['bg.limete', 'bourgmestre', li.id, null, false], ['chef1', 'chef_quartier', go.id, q1.id, false], ['chef2', 'chef_quartier', go.id, q2.id, false], ['pnc1', 'police', null, null, false], ['sn01', 'service_national', null, null, false], ['neuf', 'gouverneur', null, null, true]])
    await q('INSERT INTO utilisateurs(identifiant,nom,mdp_hash,role,commune_id,quartier_id,doit_changer_mdp) VALUES($1,$1,$2,$3,$4,$5,$6)', [i, h, r, c, k, chg]);
  await q("INSERT INTO equipes(service,commune_id,nom,effectif) VALUES('police',null,'Unité secrète',4),('service_national',null,'Équipe propreté',6),('commune',$1,'Travaux Gombe',5)", [go.id]);
  srv = creerApp().listen(0); await new Promise(o => srv.once('listening', o)); base = `http://localhost:${(srv.address() as AddressInfo).port}`;
  for (const i of ['admin1', 'gouv', 'bg.gombe', 'bg.limete', 'chef1', 'chef2', 'sn01', 'neuf']) await entrer(i);
});
after(async () => { srv.close(); await pool.end(); });

test('accès refusé sans session, sans en-tête CSRF ou avec une autre origine', async () => {
  assert.equal((await api(null, 'GET', '/api/incidents')).s, 401);
  assert.equal((await api('gouv', 'POST', '/api/instructions', {}, { 'x-kv': '0' })).s, 403);
  assert.equal((await api('gouv', 'POST', '/api/instructions', {}, { origin: 'https://ailleurs.example' })).s, 403);
});
test('changement de mot de passe imposé et 2FA obligatoire, sans rejeu', async () => {
  assert.equal((await api('neuf', 'GET', '/api/incidents')).s, 403);
  assert.equal((await api('neuf', 'POST', '/api/auth/mot-de-passe', { actuel: MDP, nouveau: 'court1' })).s, 400);
  assert.equal((await api('neuf', 'POST', '/api/auth/mot-de-passe', { actuel: MDP, nouveau: 'nouveau-mot-2-passe' })).s, 200);
  assert.equal((await api('neuf', 'GET', '/api/incidents')).s, 200);
  assert.equal((await entrer('pnc1')).mfaRequise, true); assert.equal((await api('pnc1', 'GET', '/api/incidents')).s, 403);
  const { secret } = (await api('pnc1', 'POST', '/api/auth/2fa/preparer')).d, code = codeTotp(secret, Math.floor(Date.now() / 30000));
  assert.equal((await api('pnc1', 'POST', '/api/auth/2fa/verifier', { code })).s, 200); assert.equal((await api('pnc1', 'GET', '/api/incidents')).s, 200);
  const garde = ck.pnc1; await entrer('pnc1'); assert.equal((await api('pnc1', 'POST', '/api/auth/2fa/verifier', { code })).s, 401); ck.pnc1 = garde;
});
test('TOTP conforme au vecteur RFC 6238', () => { assert.equal(codeTotp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1), '287082'); });
let secu: any, prop: any;
test('signalement citoyen : numéro de suivi, notifications, métadonnées GPS supprimées', async () => {
  const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: 'red' } }).withExif({ IFD0: { Copyright: 'SECRET-EXIF' } }).jpeg().toBuffer(); assert.ok(photo.includes('SECRET-EXIF'));
  const s = await signaler('insecurite', q1.id); assert.equal(s.s, 201); assert.match(s.d.reference, /^KV-.{5}-.{5}$/);
  const p = await signaler('insalubrite', q1.id, photo); assert.equal(p.s, 201);
  assert.equal((await signaler('insalubrite', q1.id, Buffer.from('<script>'))).s, 400);
  secu = await un('SELECT * FROM incidents WHERE reference=$1', [s.d.reference]); prop = await un('SELECT * FROM incidents WHERE reference=$1', [p.d.reference]);
  assert.equal((await api(null, 'GET', `/api/public/suivi/${s.d.reference}`)).d.statut, 'nouveau');
  const dest = (await q('SELECT u.identifiant FROM notifications n JOIN utilisateurs u ON u.id=n.utilisateur_id WHERE incident_id=$1 ORDER BY 1', [secu.id])).map(x => x.identifiant);
  assert.deepEqual(dest, ['bg.gombe', 'chef1', 'gouv', 'neuf', 'pnc1']);
  const d = (await api('chef1', 'GET', `/api/incidents/${prop.id}`)).d, img = (await api('chef1', 'GET', `/api/incidents/pieces/${d.pieces[0].id}`)).d as Buffer;
  assert.ok(!img.includes('SECRET-EXIF')); assert.equal((await api('chef2', 'GET', `/api/incidents/pieces/${d.pieces[0].id}`)).s, 404);
});
test('cloisonnement : chaque profil ne voit que son périmètre', async () => {
  const voit = async (u: string, id: string) => (await api(u, 'GET', `/api/incidents/${id}`)).s;
  for (const [u, a, b] of [['chef1', 200, 200], ['chef2', 404, 404], ['bg.gombe', 200, 200], ['bg.limete', 404, 404], ['pnc1', 200, 404], ['sn01', 404, 200], ['gouv', 200, 200], ['admin1', 403, 403]] as const) { assert.equal(await voit(u, secu.id), a, u); assert.equal(await voit(u, prop.id), b, u); }
  assert.equal((await api('bg.limete', 'GET', '/api/incidents')).d.total, 0); assert.equal((await api('sn01', 'GET', '/api/incidents')).d.total, 1);
  assert.equal((await api('bg.limete', 'GET', '/api/pilotage/carte')).d.points.length, 0); assert.equal((await api('chef1', 'GET', '/api/admin/utilisateurs')).s, 403);
  for (const u of ['gouv', 'bg.gombe', 'chef1', 'pnc1', 'sn01']) { assert.equal((await api(u, 'GET', '/api/pilotage/tableau?jours=30')).s, 200, u); }
});
test('cycle police : opérations confidentielles, transitions contrôlées', async () => {
  const P = `/api/incidents/${secu.id}`; const e = (await api('pnc1', 'GET', '/api/equipes')).d[0];
  assert.equal((await api('gouv', 'POST', P + '/statut', { vers: 'confirme' })).s, 403); assert.equal((await api('pnc1', 'POST', P + '/statut', { vers: 'cloture' })).s, 403);
  assert.equal((await api('pnc1', 'POST', P + '/statut', { vers: 'rejete', commentaire: 'non' })).s, 400);
  assert.equal((await api('chef1', 'POST', P + '/statut', { vers: 'confirme' })).s, 200);
  const corps = { incident_id: secu.id, equipe_id: e.id, prevue_le: new Date().toISOString(), consignes: 'Position discrète' };
  assert.equal((await api('bg.gombe', 'POST', '/api/interventions', corps)).s, 403); assert.equal((await api('pnc1', 'POST', '/api/interventions', corps)).s, 201);
  for (const u of ['gouv', 'bg.gombe', 'chef1']) { const brut = JSON.stringify([(await api(u, 'GET', P)).d, (await api(u, 'GET', '/api/interventions')).d, (await api(u, 'GET', '/api/pilotage/tableau')).d]); assert.ok(!/Unité secrète|Position discrète/.test(brut), u); }
  const v = (await api('pnc1', 'GET', P)).d.interventions[0];
  assert.equal((await api('pnc1', 'POST', `/api/interventions/${v.id}/terminer`, { compte_rendu: 'Compte rendu confidentiel' })).s, 409);
  assert.equal((await api('pnc1', 'POST', `/api/interventions/${v.id}/demarrer`, {})).s, 200); assert.equal((await api('pnc1', 'POST', `/api/interventions/${v.id}/terminer`, { compte_rendu: 'Compte rendu confidentiel' })).s, 200);
  assert.ok(!JSON.stringify((await api('gouv', 'GET', P)).d).includes('Compte rendu confidentiel')); assert.equal((await api('chef1', 'POST', P + '/statut', { vers: 'cloture' })).s, 403);
  assert.equal((await api('pnc1', 'POST', P + '/statut', { vers: 'cloture' })).s, 200); assert.equal((await un('SELECT count(*) n FROM notifications WHERE incident_id=$1 AND traitee_le IS NULL AND type=$2', [secu.id, 'signalement'])).n, 0);
});
test('rapports : remontée hiérarchique, gel après transmission, exports', async () => {
  const j = new Date().toISOString().slice(0, 10), corps = { periodicite: 'quotidien', debut: j, fin: j, difficultes: 'Accès difficile', besoins: 'Pelles', recommandations: 'Curage' };
  const r = (await api('chef1', 'POST', '/api/rapports', corps)).d; assert.equal((await api('bg.gombe', 'GET', `/api/rapports/${r.id}`)).s, 404);
  assert.equal((await api('chef1', 'POST', `/api/rapports/${r.id}/transmettre`)).s, 200); assert.equal((await api('bg.gombe', 'GET', `/api/rapports/${r.id}`)).s, 200);
  assert.equal((await api('bg.limete', 'GET', `/api/rapports/${r.id}`)).s, 404); assert.equal((await api('chef1', 'PUT', `/api/rapports/${r.id}`, corps)).s, 409);
  const c = (await api('bg.gombe', 'POST', '/api/rapports', corps)).d; const cd = (await api('bg.gombe', 'GET', `/api/rapports/${c.id}`)).d; assert.equal(cd.statistiques.sources[0].besoins, 'Pelles'); assert.equal(cd.statistiques.totaux.enregistres, 2);
  const pr = (await api('pnc1', 'POST', '/api/rapports', corps)).d; await api('pnc1', 'POST', `/api/rapports/${pr.id}/transmettre`);
  assert.equal((await api('gouv', 'GET', `/api/rapports/${pr.id}`)).s, 200); assert.equal((await api('bg.gombe', 'GET', `/api/rapports/${pr.id}`)).s, 404); assert.equal((await api('sn01', 'GET', `/api/rapports/${pr.id}`)).s, 404);
  assert.equal((await api('bg.gombe', 'GET', `/api/rapports/${c.id}/pdf`)).d.subarray(0, 5).toString(), '%PDF-'); assert.equal((await api('bg.gombe', 'GET', `/api/rapports/${c.id}/xlsx`)).d.subarray(0, 2).toString(), 'PK');
});
test('retards, instructions, administration et révocation', async () => {
  await q("UPDATE incidents SET echeance=now()-interval '1 hour' WHERE id=$1", [prop.id]); assert.ok(await controlerRetards() > 0); assert.equal(await controlerRetards(), 0);
  assert.equal((await api('gouv', 'POST', '/api/instructions', { objet: 'Curage urgent', contenu: 'Planifier le curage des caniveaux' })).s, 201); assert.equal((await api('chef1', 'POST', '/api/instructions', {})).s, 403);
  const n = (await api('bg.gombe', 'GET', '/api/instructions')).d[0]; assert.equal((await api('bg.gombe', 'POST', `/api/instructions/${n.id}/accuse`, { reponse: 'Bien reçu' })).s, 200); assert.equal((await api('chef1', 'POST', `/api/instructions/${n.id}/accuse`, {})).s, 404);
  const c = await un("SELECT id FROM utilisateurs WHERE identifiant='chef2'"); assert.equal((await api('admin1', 'POST', `/api/admin/utilisateurs/${c.id}/revoquer`)).s, 200); assert.equal((await api('chef2', 'GET', '/api/incidents')).s, 401);
  await assert.rejects(q('DELETE FROM journal')); assert.ok((await api('admin1', 'GET', '/api/admin/journal')).d.total > 5);
  const st = await api(null, 'GET', '/api/public/statistiques'); assert.equal(st.d.totaux.recus, 1); assert.ok(!JSON.stringify(st.d).includes('Insécurité'));
});
test('verrouillage après 5 échecs', async () => {
  for (let i = 0; i < 5; i++) await api(null, 'POST', '/api/auth/connexion', { identifiant: 'bg.limete', motDePasse: 'faux' });
  assert.equal((await api(null, 'POST', '/api/auth/connexion', { identifiant: 'bg.limete', motDePasse: MDP })).s, 401);
});
