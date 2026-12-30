import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import { config } from './config.js';
import { pool, q, tx, un, type Db } from './db.js';
import { reference } from './crypto.js';
import { idNum, journaliser, lire, parametres, roles, uuid } from './commun.js';
import { Erreur, perimetre, peutAssigner, transitionsPermises, voitOperations, serviceDe, type Statut, type Utilisateur } from './droits.js';
import { destinataires, notifier, signaler } from './notifications.js';

export const LIB_STATUT: Record<Statut, string> = { nouveau: 'Nouveau', en_attente: 'En attente de vérification', confirme: 'Confirmé', assigne: 'Assigné', en_cours: 'Intervention en cours', resolu: 'Résolu', cloture: 'Clôturé', rejete: 'Rejeté' };
export const televersement = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 5, fields: 20 } });

/** Réencode chaque image : valide le contenu réel et supprime les métadonnées (EXIF, GPS). */
export async function preparerPhotos(files: Express.Multer.File[]) {
  await fs.mkdir(config.uploads, { recursive: true });
  const images: { nom: string; data: Buffer }[] = [];
  for (const f of files) {
    try { images.push({ nom: `${randomUUID()}.jpg`, data: await sharp(f.buffer, { limitInputPixels: 50e6 }).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer() }); }
    catch { throw new Erreur(400, 'Une pièce jointe n’est pas une image valide (JPEG, PNG ou WebP)'); }
  }
  for (const i of images) await fs.writeFile(path.join(config.uploads, i.nom), i.data);
  return images.map(i => i.nom);
}
export const historiser = (db: Db, incident: string, u: string | null, action: string, ancien: Statut | null, nouveau: Statut | null, commentaire?: string | null, confidentiel = false) =>
  q('INSERT INTO incident_historique(incident_id,utilisateur_id,action,ancien_statut,nouveau_statut,commentaire,confidentiel) VALUES($1,$2,$3,$4,$5,$6,$7)', [incident, u, action, ancien, nouveau, commentaire ?? null, confidentiel], db);

export const schemaIncident = z.object({
  titre: z.string().trim().min(5, '5 caractères au minimum').max(120), description: z.string().trim().min(10, '10 caractères au minimum').max(3000),
  categorie: z.string().max(40), quartier_id: idNum, gravite: z.coerce.number().int().min(1).max(4),
  lat: z.coerce.number().min(-5.2).max(-3.7).optional(), lon: z.coerce.number().min(15).max(16.6).optional(),
});
export async function creerIncident(req: Request, d: z.infer<typeof schemaIncident>, canal: 'citoyen' | 'agent') {
  const u = canal === 'agent' ? req.u : null;
  const cat = await un('SELECT * FROM categories WHERE code=$1', [d.categorie]);
  const qt = await un('SELECT k.*, c.nom commune, ST_Y(k.centre) lat, ST_X(k.centre) lon FROM quartiers k JOIN communes c ON c.id=k.commune_id WHERE k.id=$1', [d.quartier_id]);
  if (!cat || !qt) throw new Erreur(400, 'Catégorie ou quartier inconnu');
  if (u?.role === 'chef_quartier' && u.quartier_id !== qt.id) throw new Erreur(403, 'Ce quartier n’est pas le vôtre');
  if (u?.commune_id && u.commune_id !== qt.commune_id) throw new Erreur(403, 'Cette commune n’est pas la vôtre');
  if (u && ['police', 'service_national'].includes(u.role) && cat.service !== u.role) throw new Erreur(403, 'Cette catégorie ne relève pas de votre service');
  const photos = await preparerPhotos((req.files as Express.Multer.File[]) ?? []);
  const precise = d.lat != null && d.lon != null, lat = precise ? d.lat! : qt.lat, lon = precise ? d.lon! : qt.lon;
  // La gravité déclarée par un citoyen est plafonnée : seule une vérification peut la rendre critique.
  const gravite = canal === 'citoyen' ? Math.min(d.gravite, 3) : d.gravite;
  const statut: Statut = canal === 'agent' ? 'confirme' : 'nouveau';
  const { inc, ids } = await tx(async c => {
    const p = await parametres(c);
    const inc = (await un(`INSERT INTO incidents(reference,titre,description,categorie,service,commune_id,quartier_id,position,position_precise,gravite,statut,canal,cree_par,echeance,escalade)
      VALUES($1,$2,$3,$4,$5,$6,$7,ST_SetSRID(ST_MakePoint($8,$9),4326),$10,$11,$12,$13,$14,now()+make_interval(hours=>$15),$16) RETURNING *`,
      [reference(), d.titre, d.description, cat.code, cat.service, qt.commune_id, qt.id, lon, lat, precise, gravite, statut, canal, u?.id ?? null, p[`delai_g${gravite}_h`], gravite >= p.gravite_min_gouverneur], c))!;
    for (const f of photos) await q("INSERT INTO pieces_jointes(incident_id,type,fichier,ajoute_par) VALUES($1,'signalement',$2,$3)", [inc.id, f, u?.id ?? null], c);
    await historiser(c, inc.id, u?.id ?? null, 'Signalement enregistré', null, statut);
    const ids = await notifier((await destinataires(inc, c)).filter(x => x !== u?.id), {
      type: 'signalement', urgente: gravite >= 3, incident_id: inc.id, titre: `${cat.libelle} : ${qt.nom}, ${qt.commune}`, message: d.titre, lien: `/incidents/${inc.id}` }, c);
    return { inc, ids };
  });
  signaler(ids); return inc;
}

/** Charge un incident en vérifiant le périmètre ; 404 s'il n'est pas accessible. */
export async function chargerIncident(u: Utilisateur, id: string, db?: Db, verrou = false) {
  const p: unknown[] = [lire(uuid, id)];
  const i = await un(`SELECT i.*, ST_Y(i.position) lat, ST_X(i.position) lon FROM incidents i WHERE i.id=$1 AND ${perimetre(u, p)} ${verrou ? 'FOR UPDATE' : ''}`, p, db);
  if (!i) throw new Erreur(404, 'Incident introuvable'); delete i.position; return i;
}
export const LISTE = `i.id,i.reference,i.titre,i.categorie,g.libelle categorie_libelle,g.couche,i.service,i.gravite,i.statut,i.canal,i.demo,i.declare_le,i.echeance,i.resolu_le,
  (i.echeance<now() AND i.statut NOT IN ('resolu','cloture','rejete')) en_retard, i.position_precise, c.nom commune,k.nom quartier,i.commune_id,i.quartier_id,ST_Y(i.position) lat,ST_X(i.position) lon`;
export const DEPUIS = `FROM incidents i JOIN categories g ON g.code=i.categorie JOIN communes c ON c.id=i.commune_id JOIN quartiers k ON k.id=i.quartier_id`;

export const incidents = Router();
incidents.use(roles('gouverneur', 'bourgmestre', 'chef_quartier', 'police', 'service_national'));
incidents.get('/', async (req, res) => {
  const f = lire(z.object({ statut: z.string().max(80).optional(), categorie: z.string().max(40).optional(), service: z.string().max(40).optional(), commune: idNum.optional(), quartier: idNum.optional(),
    gravite: z.coerce.number().int().optional(), retard: z.string().optional(), recherche: z.string().trim().max(80).optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }), req.query);
  const p: unknown[] = [], w = [perimetre(req.u, p)], a = (sql: string, v: unknown) => w.push(sql.replaceAll('?', `$${p.push(v)}`));
  if (f.statut) a('i.statut::text = ANY(?)', f.statut.split(','));
  if (f.categorie) a('i.categorie = ?', f.categorie);
  if (f.service) a('i.service::text = ?', f.service);
  if (f.commune) a('i.commune_id = ?', f.commune);
  if (f.quartier) a('i.quartier_id = ?', f.quartier);
  if (f.gravite) a('i.gravite = ?', f.gravite);
  if (f.retard) w.push("i.echeance<now() AND i.statut NOT IN ('resolu','cloture','rejete')");
  if (f.recherche) a('(i.titre ILIKE ? OR i.reference ILIKE ? OR k.nom ILIKE ?)', `%${f.recherche.replace(/[\\%_]/g, '\\$&')}%`);
  const ou = w.join(' AND ');
  const total = (await un(`SELECT count(*) n ${DEPUIS} WHERE ${ou}`, p)).n;
  res.json({ total, page: f.page, parPage: 20, liste: await q(`SELECT ${LISTE} ${DEPUIS} WHERE ${ou} ORDER BY i.declare_le DESC LIMIT 20 OFFSET ${(f.page - 1) * 20}`, p) });
});
incidents.post('/', roles('bourgmestre', 'chef_quartier', 'police', 'service_national'), televersement.array('photos', 5), async (req, res) => {
  const i = await creerIncident(req, lire(schemaIncident, req.body), 'agent');
  await journaliser(req, 'incident.creation', i.reference); res.status(201).json({ id: i.id, reference: i.reference });
});
incidents.get('/:id', async (req, res) => {
  const i = await chargerIncident(req.u, String(req.params.id)), ops = voitOperations(req.u, i.service);
  const p2: unknown[] = [i.id, i.categorie, i.titre];
  const [ref, historique, pieces, interventions, similaires] = await Promise.all([
    un(`SELECT ${LISTE}, r.nom responsable, o.reference doublon_reference ${DEPUIS} LEFT JOIN utilisateurs r ON r.id=i.responsable_id LEFT JOIN incidents o ON o.id=i.doublon_de WHERE i.id=$1`, [i.id]),
    q(`SELECT h.action,h.ancien_statut,h.nouveau_statut,h.commentaire,h.le,u.nom auteur FROM incident_historique h LEFT JOIN utilisateurs u ON u.id=h.utilisateur_id WHERE incident_id=$1 AND (NOT h.confidentiel OR $2) ORDER BY h.id`, [i.id, ops]),
    q('SELECT id,type,le FROM pieces_jointes WHERE incident_id=$1 ORDER BY le', [i.id]),
    ops ? q('SELECT v.*, e.nom equipe, e.effectif FROM interventions v JOIN equipes e ON e.id=v.equipe_id WHERE incident_id=$1 ORDER BY v.cree_le DESC', [i.id])
      : q('SELECT id,statut,service,prevue_le,debut_le,fin_le FROM interventions WHERE incident_id=$1 ORDER BY cree_le DESC', [i.id]),
    // Doublons probables : même catégorie, moins de 400 m, moins de 7 jours d'écart
    q(`SELECT i.id,i.reference,i.titre,i.statut,i.declare_le, round(ST_Distance(i.position::geography,o.position::geography))::int metres, round(similarity(i.titre,$3)::numeric,2) similarite
       FROM incidents o JOIN incidents i ON i.id<>o.id AND i.categorie=$2 AND ST_DWithin(i.position::geography,o.position::geography,400) AND abs(extract(epoch FROM i.declare_le-o.declare_le))<7*86400
       WHERE o.id=$1 AND i.statut<>'rejete' AND i.doublon_de IS NULL AND ${perimetre(req.u, p2)} ORDER BY metres LIMIT 5`, p2)]);
  res.json({ ...i, ...ref, historique, pieces, interventions, similaires, pilote: serviceDe(req.u) === i.service, actions: { transitions: transitionsPermises(req.u, i), assigner: peutAssigner(req.u, i), photos: peutAjouterPhoto(req.u, i), operations: ops, gravite: peutQualifier(req.u, i) } });
});
const ferme = (s: Statut) => ['cloture', 'rejete'].includes(s);
const peutQualifier = (u: Utilisateur, i: any) => !ferme(i.statut) && i.statut !== 'resolu' && (serviceDe(u) === i.service || u.role === 'chef_quartier');
const peutAjouterPhoto = (u: Utilisateur, i: any) => !ferme(i.statut) && (serviceDe(u) === i.service || u.role === 'chef_quartier');

export async function changerStatut(c: Db, i: any, vers: Statut, u: Utilisateur, commentaire?: string | null, confidentiel = false) {
  await q(`UPDATE incidents SET statut=$2::statut_incident, maj_le=now(), motif_rejet=CASE WHEN $2::statut_incident='rejete' THEN $3 ELSE motif_rejet END,
    resolu_le=CASE WHEN $2::statut_incident='resolu' THEN now() WHEN $2::statut_incident='confirme' THEN NULL ELSE resolu_le END, cloture_le=CASE WHEN $2::statut_incident='cloture' THEN now() ELSE cloture_le END WHERE id=$1`, [i.id, vers, commentaire ?? null], c);
  await historiser(c, i.id, u.id, 'Changement de statut', i.statut, vers, commentaire, confidentiel);
  if (ferme(vers)) await q('UPDATE notifications SET traitee_le=now() WHERE incident_id=$1 AND traitee_le IS NULL', [i.id], c);
  return notifier((await destinataires(i, c, vers === 'resolu' || vers === 'cloture')).filter(x => x !== u.id), {
    type: 'statut', incident_id: i.id, titre: `${i.reference} : ${LIB_STATUT[vers]}`, message: i.titre, lien: `/incidents/${i.id}` }, c);
}
incidents.post('/:id/statut', async (req, res) => {
  const b = lire(z.object({ vers: z.enum(['en_attente', 'confirme', 'rejete', 'cloture']), commentaire: z.string().trim().max(1000).optional(), doublon_de: uuid.optional() }), req.body);
  const ids = await tx(async c => {
    const i = await chargerIncident(req.u, String(req.params.id), c, true);
    if (!transitionsPermises(req.u, i).includes(b.vers)) throw new Erreur(403, 'Ce changement de statut n’est pas autorisé');
    if ((b.vers === 'rejete' || i.statut === 'resolu' && b.vers === 'confirme') && (b.commentaire?.length ?? 0) < 10) throw new Erreur(400, 'Une justification d’au moins 10 caractères est obligatoire');
    if (b.doublon_de) {
      const o = await chargerIncident(req.u, b.doublon_de, c);
      if (b.vers !== 'rejete' || o.id === i.id || o.categorie !== i.categorie) throw new Erreur(400, 'Doublon invalide');
      await q('UPDATE incidents SET doublon_de=$2 WHERE id=$1', [i.id, o.id], c);
    }
    if (!i.responsable_id) await q('UPDATE incidents SET responsable_id=$2 WHERE id=$1', [i.id, req.u.id], c);
    await journaliser(req, 'incident.statut', i.reference, { de: i.statut, vers: b.vers }, c);
    return changerStatut(c, i, b.vers, req.u, b.commentaire);
  });
  signaler(ids); res.json({ ok: true });
});
incidents.post('/:id/gravite', async (req, res) => {
  const { gravite } = lire(z.object({ gravite: z.number().int().min(1).max(4) }), req.body);
  const ids = await tx(async c => {
    const i = await chargerIncident(req.u, String(req.params.id), c, true); if (!peutQualifier(req.u, i)) throw new Erreur(403, 'Action non autorisée');
    const p = await parametres(c), monte = gravite >= p.gravite_min_gouverneur && !i.escalade;
    await q(`UPDATE incidents SET gravite=$2, echeance=declare_le+make_interval(hours=>$3), escalade=escalade OR $4, retard_notifie=false, maj_le=now() WHERE id=$1`, [i.id, gravite, p[`delai_g${gravite}_h`], monte], c);
    await historiser(c, i.id, req.u.id, `Gravité : ${i.gravite} → ${gravite}`, null, null);
    await journaliser(req, 'incident.gravite', i.reference, { de: i.gravite, vers: gravite }, c);
    if (!monte) return [];
    return notifier((await destinataires({ ...i, gravite }, c)).filter(x => x !== req.u.id), { type: 'signalement', urgente: true, incident_id: i.id, titre: `Gravité relevée : ${i.reference}`, message: i.titre, lien: `/incidents/${i.id}` }, c);
  });
  signaler(ids); res.json({ ok: true });
});
incidents.post('/:id/photos', televersement.array('photos', 5), async (req, res) => {
  const { type } = lire(z.object({ type: z.enum(['signalement', 'avant', 'apres']) }), req.body);
  const i = await chargerIncident(req.u, String(req.params.id)); if (!peutAjouterPhoto(req.u, i)) throw new Erreur(403, 'Action non autorisée');
  const noms = await preparerPhotos((req.files as Express.Multer.File[]) ?? []); if (!noms.length) throw new Erreur(400, 'Aucune photo reçue');
  for (const f of noms) await q('INSERT INTO pieces_jointes(incident_id,type,fichier,ajoute_par) VALUES($1,$2,$3,$4)', [i.id, type, f, req.u.id]);
  await historiser(pool, i.id, req.u.id, `${noms.length} photo(s) ajoutée(s)`, null, null, null, i.service === 'police' && req.u.role === 'police');
  res.json({ ok: true });
});
incidents.get('/pieces/:id', async (req, res) => {
  const p = await un('SELECT * FROM pieces_jointes WHERE id=$1', [lire(uuid, req.params.id)]); if (!p) throw new Erreur(404, 'Pièce introuvable');
  const i = await chargerIncident(req.u, p.incident_id);
  if (p.type !== 'signalement' && !voitOperations(req.u, i.service)) throw new Erreur(403, 'Pièce confidentielle');
  res.set('Cache-Control', 'private, no-store').type('jpeg').sendFile(path.join(config.uploads, path.basename(p.fichier)));
});
