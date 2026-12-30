import { Router } from 'express';
import { z } from 'zod';
import { q, tx, un, type Db } from './db.js';
import { idNum, journaliser, lire, roles, uuid } from './commun.js';
import { Erreur, peutAssigner, perimetre, serviceDe, voitOperations, type Utilisateur } from './droits.js';
import { changerStatut, chargerIncident, historiser } from './incidents.js';
import { signaler } from './notifications.js';

export const interventions = Router();
const pilotes = roles('police', 'service_national', 'bourgmestre');
interventions.use(roles('gouverneur', 'bourgmestre', 'chef_quartier', 'police', 'service_national'));

interventions.get('/', async (req, res) => {
  const f = lire(z.object({ statut: z.enum(['planifiee', 'en_cours', 'terminee', 'annulee']).optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }), req.query);
  const p: unknown[] = [], w = [perimetre(req.u, p)]; if (f.statut) w.push(`v.statut=$${p.push(f.statut)}`);
  const de = `FROM interventions v JOIN incidents i ON i.id=v.incident_id JOIN equipes e ON e.id=v.equipe_id JOIN communes c ON c.id=i.commune_id JOIN quartiers k ON k.id=i.quartier_id WHERE ${w.join(' AND ')}`;
  const total = (await un(`SELECT count(*) n ${de}`, p)).n;
  const liste = await q(`SELECT v.id,v.incident_id,v.service,v.statut,v.prevue_le,v.debut_le,v.fin_le,v.evaluation,v.demo,e.nom equipe,e.effectif,i.titre,i.reference,i.gravite,c.nom commune,k.nom quartier ${de}
    ORDER BY v.prevue_le DESC LIMIT 20 OFFSET ${(f.page - 1) * 20}`, p);
  res.json({ total, page: f.page, parPage: 20, liste: liste.map(v => voitOperations(req.u, v.service) ? v : { ...v, equipe: null, effectif: null, evaluation: null }) });
});
interventions.post('/', pilotes, async (req, res) => {
  const b = lire(z.object({ incident_id: uuid, equipe_id: idNum, prevue_le: z.coerce.date(), consignes: z.string().trim().max(2000).optional() }), req.body);
  const ids = await tx(async c => {
    const i = await chargerIncident(req.u, b.incident_id, c, true);
    if (!peutAssigner(req.u, i)) throw new Erreur(403, 'L’incident doit être confirmé et relever de votre service');
    const e = await un('SELECT * FROM equipes WHERE id=$1 AND active AND service=$2 AND (commune_id IS NULL OR commune_id=$3)', [b.equipe_id, i.service, i.commune_id], c);
    if (!e) throw new Erreur(400, 'Équipe non habilitée pour cet incident');
    await q('INSERT INTO interventions(incident_id,service,equipe_id,prevue_le,consignes,cree_par) VALUES($1,$2,$3,$4,$5,$6)', [i.id, i.service, e.id, b.prevue_le, b.consignes ?? null, req.u.id], c);
    await q('UPDATE incidents SET responsable_id=$2 WHERE id=$1', [i.id, req.u.id], c);
    await historiser(c, i.id, req.u.id, `Équipe affectée : ${e.nom}`, null, null, null, i.service === 'police');
    await journaliser(req, 'intervention.creation', i.reference, undefined, c);
    return changerStatut(c, i, 'assigne', req.u);
  });
  signaler(ids); res.status(201).json({ ok: true });
});
async function charger(u: Utilisateur, id: string, db: Db) {
  const v0 = await un('SELECT incident_id FROM interventions WHERE id=$1', [lire(uuid, id)], db); if (!v0) throw new Erreur(404, 'Intervention introuvable');
  const i = await chargerIncident(u, v0.incident_id, db, true); // verrou sur l'incident : sérialise les changements concurrents
  if (serviceDe(u) !== i.service) throw new Erreur(403, 'Cette intervention relève d’un autre service');
  return { v: await un('SELECT * FROM interventions WHERE id=$1', [id], db), i };
}
interventions.post('/:id/:action', pilotes, async (req, res) => {
  const { id, action } = lire(z.object({ id: uuid, action: z.enum(['demarrer', 'terminer', 'annuler', 'evaluer']) }), req.params);
  const b = lire(z.object({ compte_rendu: z.string().trim().max(4000).optional(), note: z.number().int().min(1).max(5).optional() }), req.body);
  const ids = await tx(async c => {
    const { v, i } = await charger(req.u, id, c), attendu = { demarrer: ['planifiee'], terminer: ['en_cours'], annuler: ['planifiee', 'en_cours'], evaluer: ['terminee'] }[action];
    if (!attendu.includes(v.statut)) throw new Erreur(409, 'Action impossible dans l’état actuel de l’intervention');
    await journaliser(req, `intervention.${action}`, i.reference, undefined, c);
    if (action === 'demarrer') { await q("UPDATE interventions SET statut='en_cours',debut_le=now() WHERE id=$1", [id], c); return changerStatut(c, i, 'en_cours', req.u); }
    if (action === 'evaluer') { if (!b.note) throw new Erreur(400, 'Note de 1 à 5 attendue'); await q('UPDATE interventions SET evaluation=$2,evaluation_commentaire=$3 WHERE id=$1', [id, b.note, b.compte_rendu ?? null], c); return []; }
    if ((b.compte_rendu?.length ?? 0) < 10) throw new Erreur(400, action === 'terminer' ? 'Un compte rendu d’au moins 10 caractères est obligatoire' : 'Un motif d’au moins 10 caractères est obligatoire');
    await q('UPDATE interventions SET statut=$2,fin_le=now(),compte_rendu=$3 WHERE id=$1', [id, action === 'terminer' ? 'terminee' : 'annulee', b.compte_rendu], c);
    await historiser(c, i.id, req.u.id, action === 'terminer' ? 'Compte rendu d’intervention' : 'Intervention annulée', null, null, b.compte_rendu, i.service === 'police');
    return changerStatut(c, i, action === 'terminer' ? 'resolu' : 'confirme', req.u);
  });
  signaler(ids); res.json({ ok: true });
});

export const equipes = Router();
equipes.use(pilotes);
equipes.get('/', async (req, res) => {
  res.json(await q(`SELECT e.*, c.nom commune, (SELECT count(*) FROM interventions v WHERE v.equipe_id=e.id AND v.statut IN ('planifiee','en_cours')) en_charge
    FROM equipes e LEFT JOIN communes c ON c.id=e.commune_id WHERE e.service::text=$1 AND ($2::int IS NULL OR e.commune_id IS NULL OR e.commune_id=$2) ORDER BY e.active DESC, e.nom`, [serviceDe(req.u), req.u.commune_id]));
});
equipes.post('/', async (req, res) => {
  const b = lire(z.object({ nom: z.string().trim().min(3).max(80), effectif: z.coerce.number().int().min(1).max(500), commune_id: idNum.nullish() }), req.body);
  await q('INSERT INTO equipes(service,commune_id,nom,effectif) VALUES($1,$2,$3,$4)', [serviceDe(req.u), req.u.commune_id ?? b.commune_id ?? null, b.nom, b.effectif]);
  await journaliser(req, 'equipe.creation', b.nom); res.status(201).json({ ok: true });
});
equipes.post('/:id/activation', async (req, res) => {
  const { active } = lire(z.object({ active: z.boolean() }), req.body);
  const r = await un('UPDATE equipes SET active=$2 WHERE id=$1 AND service::text=$3 AND ($4::int IS NULL OR commune_id=$4) RETURNING nom', [lire(idNum, req.params.id), active, serviceDe(req.u), req.u.commune_id]);
  if (!r) throw new Erreur(404, 'Équipe introuvable'); await journaliser(req, active ? 'equipe.activation' : 'equipe.desactivation', r.nom); res.json({ ok: true });
});
