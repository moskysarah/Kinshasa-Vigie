import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { q, un } from './db.js';
import { lire } from './commun.js';
import { Erreur } from './droits.js';
import { creerIncident, schemaIncident, televersement } from './incidents.js';
export const publique = Router();
const limite = (n: number, min: number) => rateLimit({ windowMs: min * 60e3, limit: n, standardHeaders: true, legacyHeaders: false, message: { erreur: 'Trop de demandes, réessayez plus tard' } });
publique.get('/referentiel', async (_q, res) => {
  const [communes, quartiers, categories] = await Promise.all([q('SELECT id,nom,ST_Y(centre) lat,ST_X(centre) lon FROM communes ORDER BY nom'), q('SELECT id,commune_id,nom,ST_Y(centre) lat,ST_X(centre) lon FROM quartiers ORDER BY nom'), q('SELECT code,libelle,service,couche FROM categories ORDER BY ordre')]);
  res.json({ communes, quartiers, categories });
});
/** Agrégats uniquement : ni position, ni texte, ni catégorie de sécurité. */
publique.get('/statistiques', async (_q, res) => {
  const base = "FROM incidents i JOIN categories g ON g.code=i.categorie WHERE g.service<>'police' AND i.statut<>'rejete' AND i.declare_le>now()-interval '30 days'";
  const [t, parCategorie, parCommune] = await Promise.all([
    un(`SELECT count(*) recus, count(*) FILTER (WHERE statut IN ('resolu','cloture')) resolus, count(*) FILTER (WHERE statut IN ('confirme','assigne','en_cours')) en_traitement, count(*) FILTER (WHERE i.demo) demo ${base}`),
    q(`SELECT g.libelle nom, count(*) recus, count(*) FILTER (WHERE statut IN ('resolu','cloture')) resolus ${base} GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT c.nom, x.recus, x.resolus FROM communes c LEFT JOIN (SELECT i.commune_id, count(*) recus, count(*) FILTER (WHERE statut IN ('resolu','cloture')) resolus ${base} GROUP BY 1) x ON x.commune_id=c.id ORDER BY 1`)]);
  res.json({ totaux: t, parCategorie, parCommune });
});
publique.post('/signalements', limite(10, 60), televersement.array('photos', 5), async (req, res) => {
  const i = await creerIncident(req, lire(schemaIncident, req.body), 'citoyen'); res.status(201).json({ reference: i.reference });
});
publique.get('/suivi/:reference', limite(40, 15), async (req, res) => {
  const r = lire(z.string().trim().toUpperCase().regex(/^KV-[2-9A-Z]{5}-[2-9A-Z]{5}$/, 'format attendu : KV-XXXXX-XXXXX'), req.params.reference);
  const i = await un(`SELECT i.id,i.reference,i.titre,i.statut,i.motif_rejet,i.declare_le,i.maj_le,g.libelle categorie,c.nom commune,k.nom quartier FROM incidents i JOIN categories g ON g.code=i.categorie JOIN communes c ON c.id=i.commune_id JOIN quartiers k ON k.id=i.quartier_id WHERE i.reference=$1 AND i.canal='citoyen'`, [r]);
  if (!i) throw new Erreur(404, 'Aucun signalement ne correspond à ce numéro');
  const etapes = await q('SELECT nouveau_statut statut, le FROM incident_historique WHERE incident_id=$1 AND nouveau_statut IS NOT NULL ORDER BY id', [i.id]);
  delete i.id; res.json({ ...i, etapes });
});
