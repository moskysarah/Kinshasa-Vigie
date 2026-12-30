import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { q, type Db, pool } from './db.js';
import { Erreur, type Role, type Utilisateur } from './droits.js';
declare global { namespace Express { interface Request { u: Utilisateur; jetonHash: string; mfaOk: boolean } } }
export const lire = <T extends z.ZodType>(s: T, v: unknown): z.infer<T> => {
  const r = s.safeParse(v ?? {});
  if (!r.success) throw new Erreur(400, r.error.issues.map(i => `${i.path.join('.') || 'saisie'} : ${i.message}`).join(' ; '));
  return r.data;
};
export const roles = (...r: Role[]) => (req: Request, _s: Response, n: NextFunction) => {
  if (!r.includes(req.u.role)) throw new Erreur(403, 'Action non autorisée pour votre profil'); n();
};
export const uuid = z.uuid('identifiant invalide');
export const idNum = z.coerce.number().int().positive().max(2147483647);
export const journaliser = (req: Request, action: string, cible?: string, details?: object, db: Db = pool) =>
  q('INSERT INTO journal(utilisateur_id,action,cible,details,ip) VALUES($1,$2,$3,$4,$5)', [req.u?.id ?? null, action, cible ?? null, details ?? null, req.ip], db);
export async function parametres(db: Db = pool): Promise<Record<string, number>> {
  return Object.fromEntries((await q('SELECT cle,valeur FROM parametres', [], db)).map(r => [r.cle, r.valeur]));
}
