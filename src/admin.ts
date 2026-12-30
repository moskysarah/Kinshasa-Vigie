import { Router } from 'express';
import { z } from 'zod';
import { q, tx, un } from './db.js';
import { hacher, motDePasseTemporaire } from './crypto.js';
import { idNum, journaliser, lire, roles, uuid } from './commun.js';
import { Erreur } from './droits.js';
import { deconnecterSockets } from './notifications.js';
export const admin = Router();
admin.use(roles('admin'));
admin.get('/utilisateurs', async (req, res) => {
  const f = lire(z.object({ recherche: z.string().trim().max(80).default(''), role: z.string().max(30).default(''), page: z.coerce.number().int().min(1).max(10000).default(1) }), req.query);
  const p = [`%${f.recherche.replace(/[\\%_]/g, '\\$&')}%`, f.role], w = "(u.identifiant ILIKE $1 OR u.nom ILIKE $1 OR c.nom ILIKE $1 OR k.nom ILIKE $1) AND ($2='' OR u.role::text=$2)";
  const de = `FROM utilisateurs u LEFT JOIN communes c ON c.id=u.commune_id LEFT JOIN quartiers k ON k.id=u.quartier_id WHERE ${w}`;
  res.json({ total: (await un(`SELECT count(*) n ${de}`, p)).n, page: f.page, parPage: 20, liste: await q(`SELECT u.id,u.identifiant,u.nom,u.role,u.actif,u.totp_actif,u.demo,u.verrouille_jusqua>now() verrou,c.nom commune,k.nom quartier,(SELECT max(le) FROM connexions x WHERE x.utilisateur_id=u.id AND resultat='succès') derniere ${de} ORDER BY u.role,u.nom LIMIT 20 OFFSET ${(f.page - 1) * 20}`, p) });
});
admin.post('/utilisateurs', async (req, res) => {
  const b = lire(z.object({ identifiant: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{4,60}$/, 'lettres, chiffres, point, tiret (4 à 60)'), nom: z.string().trim().min(3).max(120), role: z.enum(['admin', 'gouverneur', 'bourgmestre', 'chef_quartier', 'police', 'service_national']), commune_id: idNum.nullish(), quartier_id: idNum.nullish() }), req.body);
  let commune = b.commune_id ?? null, quartier = b.quartier_id ?? null;
  if (['admin', 'gouverneur'].includes(b.role)) commune = quartier = null;
  if (b.role !== 'chef_quartier') quartier = null;
  if (b.role === 'bourgmestre' && !commune) throw new Erreur(400, 'Commune obligatoire');
  if (b.role === 'chef_quartier') { if (!quartier) throw new Erreur(400, 'Quartier obligatoire'); commune = (await un('SELECT commune_id FROM quartiers WHERE id=$1', [quartier]))?.commune_id; }
  if (await un('SELECT 1 FROM utilisateurs WHERE identifiant=$1', [b.identifiant])) throw new Erreur(409, 'Identifiant déjà utilisé');
  const mdp = motDePasseTemporaire();
  await q('INSERT INTO utilisateurs(identifiant,nom,mdp_hash,role,commune_id,quartier_id) VALUES($1,$2,$3,$4,$5,$6)', [b.identifiant, b.nom, await hacher(mdp), b.role, commune, quartier]);
  await journaliser(req, 'compte.creation', b.identifiant, { role: b.role }); res.status(201).json({ motDePasseTemporaire: mdp });
});
admin.post('/utilisateurs/:id/:action', async (req, res) => {
  const { id, action } = lire(z.object({ id: uuid, action: z.enum(['revoquer', 'reactiver', 'reinitialiser', 'reinitialiser-2fa']) }), req.params);
  if (id === req.u.id) throw new Erreur(400, 'Vous ne pouvez pas modifier votre propre compte ici');
  const u = await un('SELECT identifiant FROM utilisateurs WHERE id=$1', [id]); if (!u) throw new Erreur(404, 'Compte introuvable');
  let mdp: string | undefined; if (action === 'reinitialiser') mdp = motDePasseTemporaire();
  const h = mdp && await hacher(mdp);
  await tx(async c => {
    if (action === 'revoquer') await q('UPDATE utilisateurs SET actif=false WHERE id=$1', [id], c);
    if (action === 'reactiver') await q('UPDATE utilisateurs SET actif=true WHERE id=$1', [id], c);
    if (h) await q('UPDATE utilisateurs SET mdp_hash=$2, doit_changer_mdp=true, echecs=0, verrouille_jusqua=NULL WHERE id=$1', [id, h], c);
    if (action === 'reinitialiser-2fa') await q('UPDATE utilisateurs SET totp_actif=false, totp_secret=NULL, totp_dernier_pas=NULL WHERE id=$1', [id], c);
    await q('DELETE FROM sessions WHERE utilisateur_id=$1', [id], c); await journaliser(req, `compte.${action}`, u.identifiant, undefined, c);
  });
  deconnecterSockets(id); res.json({ ok: true, motDePasseTemporaire: mdp });
});
admin.get('/journal', async (req, res) => {
  const { page } = lire(z.object({ page: z.coerce.number().int().min(1).max(100000).default(1) }), req.query);
  res.json({ total: (await un('SELECT count(*) n FROM journal')).n, page, parPage: 30, liste: await q('SELECT j.*,u.identifiant FROM journal j LEFT JOIN utilisateurs u ON u.id=j.utilisateur_id ORDER BY j.id DESC LIMIT 30 OFFSET $1', [(page - 1) * 30]) });
});
admin.get('/parametres', async (_r, res) => { res.json(await q('SELECT * FROM parametres ORDER BY cle')); });
admin.put('/parametres/:cle', async (req, res) => {
  const { valeur } = lire(z.object({ valeur: z.number().int().min(1).max(1000) }), req.body);
  if (req.params.cle === 'gravite_min_gouverneur' && valeur > 4) throw new Erreur(400, 'Valeur de 1 à 4');
  const r = await un('UPDATE parametres p SET valeur=$2 FROM parametres a WHERE p.cle=$1 AND a.cle=p.cle RETURNING a.valeur ancien', [req.params.cle, valeur]); if (!r) throw new Erreur(404, 'Paramètre inconnu');
  await journaliser(req, 'parametre.modification', String(req.params.cle), { de: r.ancien, vers: valeur }); res.json({ ok: true });
});
admin.post('/quartiers', async (req, res) => {
  const b = lire(z.object({ commune_id: idNum, nom: z.string().trim().min(2).max(80), lat: z.number().min(-5.2).max(-3.7), lon: z.number().min(15).max(16.6) }), req.body);
  if (await un('SELECT 1 FROM quartiers WHERE commune_id=$1 AND lower(nom)=lower($2)', [b.commune_id, b.nom])) throw new Erreur(409, 'Ce quartier existe déjà');
  await q('INSERT INTO quartiers(commune_id,nom,centre,position_approximative) VALUES($1,$2,ST_SetSRID(ST_MakePoint($3,$4),4326),false)', [b.commune_id, b.nom, b.lon, b.lat]);
  await journaliser(req, 'quartier.creation', b.nom); res.status(201).json({ ok: true });
});
