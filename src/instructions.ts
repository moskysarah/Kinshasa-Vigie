import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from './db.js';
import { idNum, journaliser, lire, roles } from './commun.js';
import { Erreur } from './droits.js';
import { notifier, signaler } from './notifications.js';
export const instructions = Router();
instructions.use(roles('gouverneur', 'bourgmestre', 'chef_quartier'));
instructions.get('/', async (req, res) => {
  res.json(await q(`SELECT n.*, a.nom auteur, a.id=$1 emise, d.accuse_le, d.reponse,
    CASE WHEN a.id=$1 THEN (SELECT json_agg(json_build_object('nom',x.nom,'accuse_le',y.accuse_le,'reponse',y.reponse) ORDER BY x.nom) FROM instruction_destinataires y JOIN utilisateurs x ON x.id=y.utilisateur_id WHERE y.instruction_id=n.id) END suivi
    FROM instructions n JOIN utilisateurs a ON a.id=n.auteur_id LEFT JOIN instruction_destinataires d ON d.instruction_id=n.id AND d.utilisateur_id=$1
    WHERE a.id=$1 OR d.utilisateur_id IS NOT NULL ORDER BY n.id DESC LIMIT 100`, [req.u.id]));
});
instructions.get('/destinataires', roles('gouverneur', 'bourgmestre'), async (req, res) => {
  res.json(req.u.role === 'gouverneur' ? await q("SELECT c.id, c.nom FROM communes c WHERE EXISTS (SELECT 1 FROM utilisateurs u WHERE u.role='bourgmestre' AND u.actif AND u.commune_id=c.id) ORDER BY 2")
    : await q("SELECT k.id, k.nom FROM quartiers k WHERE commune_id=$1 AND EXISTS (SELECT 1 FROM utilisateurs u WHERE u.role='chef_quartier' AND u.actif AND u.quartier_id=k.id) ORDER BY 2", [req.u.commune_id]));
});
instructions.post('/', roles('gouverneur', 'bourgmestre'), async (req, res) => {
  const b = lire(z.object({ objet: z.string().trim().min(5).max(150), contenu: z.string().trim().min(10).max(4000), prioritaire: z.boolean().default(false), zones: z.array(idNum).max(500).default([]) }), req.body);
  const ids = await tx(async c => {
    const dest = req.u.role === 'gouverneur'
      ? await q("SELECT id FROM utilisateurs WHERE actif AND role='bourgmestre' AND (cardinality($1::int[])=0 OR commune_id=ANY($1))", [b.zones], c)
      : await q("SELECT id FROM utilisateurs WHERE actif AND role='chef_quartier' AND commune_id=$2 AND (cardinality($1::int[])=0 OR quartier_id=ANY($1))", [b.zones, req.u.commune_id], c);
    if (!dest.length) throw new Erreur(400, 'Aucun destinataire actif');
    const [n] = await q('INSERT INTO instructions(auteur_id,objet,contenu,prioritaire) VALUES($1,$2,$3,$4) RETURNING id', [req.u.id, b.objet, b.contenu, b.prioritaire], c);
    await q('INSERT INTO instruction_destinataires(instruction_id,utilisateur_id) SELECT $1, x FROM unnest($2::uuid[]) x', [n.id, dest.map(d => d.id)], c);
    await journaliser(req, 'instruction.transmission', String(n.id), { destinataires: dest.length }, c);
    return notifier(dest.map(d => d.id), { type: 'instruction', urgente: b.prioritaire, titre: 'Instruction officielle', message: b.objet, lien: '/instructions' }, c);
  });
  signaler(ids); res.status(201).json({ ok: true, destinataires: ids.length });
});
instructions.post('/:id/accuse', async (req, res) => {
  const b = lire(z.object({ reponse: z.string().trim().max(2000).optional() }), req.body), id = lire(idNum, req.params.id);
  const ids = await tx(async c => {
    const [r] = await q('UPDATE instruction_destinataires SET accuse_le=coalesce(accuse_le,now()), reponse=coalesce(nullif($3,\'\'),reponse) WHERE instruction_id=$1 AND utilisateur_id=$2 RETURNING 1', [id, req.u.id, b.reponse ?? null], c);
    if (!r) throw new Erreur(404, 'Instruction introuvable');
    const [n] = await q('SELECT auteur_id,objet FROM instructions WHERE id=$1', [id], c);
    return notifier([n.auteur_id], { type: 'instruction', titre: `${req.u.nom} : ${b.reponse ? 'réponse' : 'accusé de réception'}`, message: n.objet, lien: '/instructions' }, c);
  });
  signaler(ids); res.json({ ok: true });
});
