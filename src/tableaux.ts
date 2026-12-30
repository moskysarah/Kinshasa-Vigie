import { Router } from 'express';
import { z } from 'zod';
import { q, un } from './db.js';
import { lire, parametres, roles } from './commun.js';
import { perimetre, serviceDe } from './droits.js';
import { DEPUIS, LISTE } from './incidents.js';

const ACTIF = "i.statut NOT IN ('resolu','cloture','rejete')";
const CONFIRME = "i.statut IN ('confirme','assigne','en_cours')";
export const tableaux = Router();
tableaux.use(roles('gouverneur', 'bourgmestre', 'chef_quartier', 'police', 'service_national'));

tableaux.get('/tableau', async (req, res) => {
  const { jours } = lire(z.object({ jours: z.coerce.number().int().min(7).max(365).default(30) }), req.query);
  const p: unknown[] = [jours], w = perimetre(req.u, p), J = '(current_date - $1::int + 1)';
  const seul: unknown[] = [], ws = perimetre(req.u, seul);
  const parQuartier = req.u.commune_id != null;
  const pilote = serviceDe(req.u);
  const [c, serie, semaine, services, categories, zones, aTraiter, agenda, urgents] = await Promise.all([
    un(`SELECT count(*) FILTER (WHERE declare_le>=${J}) recus, count(*) FILTER (WHERE declare_le<${J} AND declare_le>=${J}-$1::int) recus_avant,
      count(*) FILTER (WHERE resolu_le>=${J}) resolus, count(*) FILTER (WHERE resolu_le<${J} AND resolu_le>=${J}-$1::int) resolus_avant,
      count(*) FILTER (WHERE ${ACTIF}) actifs, count(*) FILTER (WHERE ${ACTIF} AND echeance<now()) retard, count(*) FILTER (WHERE ${ACTIF} AND gravite=4) critiques,
      count(*) FILTER (WHERE i.statut IN ('nouveau','en_attente')) a_verifier, count(*) FILTER (WHERE i.statut='en_cours') en_cours,
      round(100.0*count(*) FILTER (WHERE declare_le>=${J} AND i.statut NOT IN ('nouveau','en_attente'))/nullif(count(*) FILTER (WHERE declare_le>=${J}),0)) taux_verification,
      round(100.0*count(*) FILTER (WHERE declare_le>=${J} AND i.statut IN ('resolu','cloture'))/nullif(count(*) FILTER (WHERE declare_le>=${J} AND i.statut<>'rejete'),0)) taux_resolution,
      round(100.0*count(*) FILTER (WHERE resolu_le>=${J} AND resolu_le<=echeance)/nullif(count(*) FILTER (WHERE resolu_le>=${J}),0)) taux_delais,
      count(*) FILTER (WHERE i.demo) demo FROM incidents i WHERE ${w}`, p),
    q(`SELECT to_char(d,'YYYY-MM-DD') jour, (SELECT count(*) FROM incidents i WHERE ${w} AND declare_le>=d AND declare_le<d+interval '1 day') recus,
      (SELECT count(*) FROM incidents i WHERE ${w} AND resolu_le>=d AND resolu_le<d+interval '1 day') resolus FROM generate_series(${J}::timestamp, current_date, '1 day') d ORDER BY d`, p),
    q(`SELECT to_char(d,'YYYY-MM-DD') jour, count(i.id) FILTER (WHERE gravite<3) courants, count(i.id) FILTER (WHERE gravite>=3) urgents
      FROM generate_series(current_date-6, current_date, interval '1 day') d LEFT JOIN incidents i ON declare_le>=d AND declare_le<d+interval '1 day' AND ${ws} GROUP BY d ORDER BY d`, seul),
    q(`SELECT i.service, count(*) n, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus FROM incidents i WHERE declare_le>=${J} AND ${w} GROUP BY 1`, p),
    q(`SELECT g.libelle, count(*) n, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus FROM incidents i JOIN categories g ON g.code=i.categorie WHERE declare_le>=${J} AND ${w} GROUP BY 1 ORDER BY 2 DESC`, p),
    q(`WITH f AS (SELECT * FROM incidents i WHERE ${w})
      SELECT z.id, z.nom, count(f.id) FILTER (WHERE declare_le>=${J}) recus, count(f.id) FILTER (WHERE f.statut NOT IN ('resolu','cloture','rejete')) actifs,
        count(f.id) FILTER (WHERE f.statut NOT IN ('resolu','cloture','rejete') AND echeance<now()) retard,
        round(100.0*count(f.id) FILTER (WHERE declare_le>=${J} AND f.statut IN ('resolu','cloture'))/nullif(count(f.id) FILTER (WHERE declare_le>=${J} AND f.statut<>'rejete'),0)) taux,
        round((avg(extract(epoch FROM resolu_le-declare_le)/3600) FILTER (WHERE resolu_le>=${J}))::numeric) delai_h,
        ARRAY(SELECT (SELECT count(*) FROM f f2 WHERE f2.${parQuartier ? 'quartier_id' : 'commune_id'}=z.id AND declare_le>=d AND declare_le<d+interval '7 day')::int FROM generate_series(current_date-55,current_date,interval '7 day') d) tendance
      FROM ${parQuartier ? 'quartiers' : 'communes'} z LEFT JOIN f ON f.${parQuartier ? 'quartier_id' : 'commune_id'}=z.id
      ${parQuartier ? `WHERE z.commune_id=${Number(req.u.commune_id)}` + (req.u.quartier_id ? ` AND z.id=${Number(req.u.quartier_id)}` : '') : ''} GROUP BY z.id, z.nom ORDER BY z.nom`, p),
    q(`SELECT ${LISTE} ${DEPUIS} WHERE ${ws} AND ${req.u.role === 'gouverneur' ? `${ACTIF} AND i.escalade` : pilote ? `(i.statut IN ('nouveau','en_attente') OR (i.statut='confirme' AND i.service='${pilote}'))` : "i.statut IN ('nouveau','en_attente')"} ORDER BY i.gravite DESC, i.echeance LIMIT 6`, seul),
    q(`SELECT v.id,v.incident_id,v.service,v.statut,v.prevue_le,i.titre,k.nom quartier FROM interventions v JOIN incidents i ON i.id=v.incident_id JOIN quartiers k ON k.id=i.quartier_id
       WHERE ${ws} AND v.statut<>'annulee' AND v.prevue_le BETWEEN now()-interval '45 days' AND now()+interval '45 days' ORDER BY v.prevue_le`, seul),
    un(`SELECT count(*) n FROM incidents i WHERE ${ws} AND ${ACTIF} AND gravite>=3`, seul)]);
  res.json({ jours, compteurs: { ...c, urgents: urgents.n }, serie, semaine, services, categories, zones, niveau: parQuartier ? 'quartier' : 'commune', aTraiter, agenda });
});

/** Couleur d'une zone, selon les règles du cahier des charges. */
export const couleurZone = (z: { confirmes: number; attente: number; total: number }, p: Record<string, number>) =>
  z.confirmes >= p.seuil_rouge ? 'rouge' : z.confirmes >= p.seuil_orange ? 'orange' : z.attente > 0 ? 'jaune' : z.confirmes > 0 ? 'orange' : z.total > 0 ? 'vert' : 'gris';

tableaux.get('/carte', async (req, res) => {
  const { couche } = lire(z.object({ couche: z.enum(['toutes', 'insecurite', 'insalubrite', 'inondation', 'infrastructure', 'interventions']).default('toutes') }), req.query);
  const p: unknown[] = [], w = perimetre(req.u, p);
  const f = couche === 'toutes' ? 'TRUE' : couche === 'interventions' ? "i.statut='en_cours'" : `g.couche='${couche}'`;
  const zone = (t: 'communes' | 'quartiers', col: string, filtre: string) => q(`SELECT z.id,z.nom,ST_Y(z.centre) lat,ST_X(z.centre) lon,z.position_approximative${t === 'communes' ? ',ST_AsGeoJSON(z.limites,5)::json limites' : ',c.nom commune'},
      count(i.id) FILTER (WHERE ${CONFIRME}) confirmes, count(i.id) FILTER (WHERE i.statut IN ('nouveau','en_attente')) attente, count(i.id) total
    FROM ${t} z ${t === 'quartiers' ? 'JOIN communes c ON c.id=z.commune_id' : ''} LEFT JOIN (SELECT i.* FROM incidents i JOIN categories g ON g.code=i.categorie WHERE ${w} AND ${f}) i ON i.${col}=z.id
    WHERE ${filtre} GROUP BY z.id ${t === 'quartiers' ? ',c.nom' : ''} ORDER BY z.nom`, p);
  const co = Number(req.u.commune_id), qu = Number(req.u.quartier_id);
  const [par, communes, quartiers, points] = await Promise.all([parametres(),
    zone('communes', 'commune_id', co ? `z.id=${co}` : 'TRUE'), zone('quartiers', 'quartier_id', qu ? `z.id=${qu}` : co ? `z.commune_id=${co}` : 'TRUE'),
    q(`SELECT ${LISTE} ${DEPUIS} WHERE ${w} AND ${f} AND (${ACTIF} OR i.resolu_le>now()-interval '14 days') ORDER BY i.declare_le DESC LIMIT 2000`, p)]);
  const col = (z: any) => ({ ...z, couleur: couleurZone(z, par) });
  res.json({ communes: communes.map(col), quartiers: quartiers.map(col), points, seuils: { rouge: par.seuil_rouge, orange: par.seuil_orange } });
});
