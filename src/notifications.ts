import type { Server } from 'socket.io';
import { Router } from 'express';
import { z } from 'zod';
import { q, un, type Db } from './db.js';
import { idNum, lire, parametres } from './commun.js';
let io: Server | undefined;
export const brancher = (s: Server) => { io = s; };
export const deconnecterSockets = (id: string) => io?.in(`u:${id}`).disconnectSockets(true);
/** Signal temps réel à envoyer APRÈS validation de la transaction. */
export const signaler = (ids: string[]) => { for (const id of new Set(ids)) io?.to(`u:${id}`).emit('notification'); };

interface N { type: string; urgente?: boolean; titre: string; message: string; lien?: string; incident_id?: string }
export async function notifier(ids: string[], n: N, db: Db) {
  const uniques = [...new Set(ids)]; if (!uniques.length) return uniques;
  await q(`INSERT INTO notifications(utilisateur_id,incident_id,type,urgente,titre,message,lien)
    SELECT x,$2,$3,$4,$5,$6,$7 FROM unnest($1::uuid[]) x`, [uniques, n.incident_id ?? null, n.type, !!n.urgente, n.titre, n.message, n.lien ?? null], db);
  return uniques;
}
/** Destinataires d'un incident : chef de quartier, service compétent, bourgmestre, puis Gouverneur selon la gravité. */
export async function destinataires(i: { commune_id: number; quartier_id: number; service: string; gravite: number }, db: Db, gouverneur = true) {
  const p = await parametres(db);
  return (await q(`SELECT id FROM utilisateurs WHERE actif AND (
      (role='chef_quartier' AND quartier_id=$2) OR (role='bourgmestre' AND commune_id=$1)
      OR (role::text=$3 AND (commune_id IS NULL OR commune_id=$1)) OR (role='gouverneur' AND $4))`,
    [i.commune_id, i.quartier_id, i.service, gouverneur && i.gravite >= p.gravite_min_gouverneur], db)).map(r => r.id as string);
}
export const notifications = Router();
notifications.get('/', async (req, res) => {
  const { filtre, page } = lire(z.object({ filtre: z.enum(['toutes', 'non_lues', 'urgentes', 'normales', 'en_attente', 'traitees', 'retards']).default('toutes'), page: z.coerce.number().int().min(1).default(1) }), req.query);
  const w = { toutes: 'TRUE', non_lues: 'lue_le IS NULL', urgentes: 'urgente AND traitee_le IS NULL', normales: 'NOT urgente AND traitee_le IS NULL', en_attente: 'traitee_le IS NULL', traitees: 'traitee_le IS NOT NULL', retards: "type='retard'" }[filtre];
  const [liste, compte] = await Promise.all([
    q(`SELECT * FROM notifications WHERE utilisateur_id=$1 AND ${w} ORDER BY id DESC LIMIT 25 OFFSET $2`, [req.u.id, (page - 1) * 25]),
    un(`SELECT count(*) toutes, count(*) FILTER (WHERE lue_le IS NULL) non_lues, count(*) FILTER (WHERE urgente AND traitee_le IS NULL) urgentes,
      count(*) FILTER (WHERE NOT urgente AND traitee_le IS NULL) normales, count(*) FILTER (WHERE traitee_le IS NULL) en_attente,
      count(*) FILTER (WHERE traitee_le IS NOT NULL) traitees, count(*) FILTER (WHERE type='retard') retards FROM notifications WHERE utilisateur_id=$1`, [req.u.id])]);
  res.json({ liste, compte });
});
notifications.post('/tout-lire', async (req, res) => { await q('UPDATE notifications SET lue_le=now() WHERE utilisateur_id=$1 AND lue_le IS NULL', [req.u.id]); res.json({ ok: true }); });
notifications.post('/:id/:action', async (req, res) => {
  const { id, action } = lire(z.object({ id: idNum, action: z.enum(['lire', 'traiter']) }), req.params);
  await q(`UPDATE notifications SET lue_le=coalesce(lue_le,now()) ${action === 'traiter' ? ', traitee_le=coalesce(traitee_le,now())' : ''} WHERE id=$1 AND utilisateur_id=$2`, [id, req.u.id]);
  res.json({ ok: true });
});
