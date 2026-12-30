import { Router, type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import QR from 'qrcode';
import { z } from 'zod';
import { config } from './config.js';
import { q, un } from './db.js';
import { chiffrer, dechiffrer, hacher, jeton, secretTotp, sha, verifier, verifierTotp } from './crypto.js';
import { journaliser, lire } from './commun.js';
import { Erreur, type Utilisateur } from './droits.js';
import { deconnecterSockets } from './notifications.js';

const COOKIE = 'kv_session', DUREE_H = 10, INACTIVITE_MIN = 60;
const lireCookie = (h?: string) => h?.split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
const COLS = `u.id,u.identifiant,u.nom,u.role,u.commune_id,u.quartier_id,u.doit_changer_mdp,u.totp_actif,u.demo,c.nom commune,k.nom quartier`;

export async function sessionDepuisCookie(entete?: string) {
  const j = lireCookie(entete); if (!j) return null;
  const h = sha(j);
  const r = await un(`UPDATE sessions s SET vue_le=now() FROM utilisateurs u LEFT JOIN communes c ON c.id=u.commune_id LEFT JOIN quartiers k ON k.id=u.quartier_id
    WHERE s.jeton_hash=$1 AND u.id=s.utilisateur_id AND u.actif AND s.expire_le>now() AND s.vue_le > now()-make_interval(mins=>$2)
    RETURNING s.mfa_ok, ${COLS}`, [h, INACTIVITE_MIN]);
  if (!r) return null;
  const { mfa_ok, ...u } = r; return { u: u as Utilisateur, mfaOk: mfa_ok as boolean, hash: h };
}
export const mfaRequise = (u: Utilisateur) => u.totp_actif || config.mfaRoles.includes(u.role);
/** Session présente, mais étapes (2FA, mot de passe) éventuellement incomplètes. */
export async function session(req: Request, _r: Response, n: NextFunction) {
  const s = await sessionDepuisCookie(req.headers.cookie);
  if (!s) throw new Erreur(401, 'Session expirée ou absente');
  req.u = s.u; req.mfaOk = s.mfaOk; req.jetonHash = s.hash; n();
}
/** Accès complet aux données. */
export function complete(req: Request, _r: Response, n: NextFunction) {
  if (mfaRequise(req.u) && !req.mfaOk) throw new Erreur(403, 'Double authentification requise');
  if (req.u.doit_changer_mdp) throw new Erreur(403, 'Vous devez d’abord changer votre mot de passe');
  n();
}
const mdpFort = z.string().min(12, '12 caractères au minimum').max(128)
  .refine(s => /[a-zà-ÿ]/i.test(s) && /\d/.test(s), 'doit contenir des lettres et des chiffres');
const etat = (req: Request) => ({ utilisateur: req.u, mfaRequise: mfaRequise(req.u) && !req.mfaOk });
const limite = rateLimit({ windowMs: 15 * 60e3, limit: 30, standardHeaders: true, legacyHeaders: false, message: { erreur: 'Trop de tentatives, réessayez plus tard' } });
let factice: Promise<string>;

export const auth = Router();
auth.post('/connexion', limite, async (req, res) => {
  const { identifiant, motDePasse } = lire(z.object({ identifiant: z.string().trim().toLowerCase().max(80), motDePasse: z.string().max(128) }), req.body);
  const u = await un('SELECT id,mdp_hash,actif,verrouille_jusqua>now() verrou FROM utilisateurs WHERE identifiant=$1', [identifiant]);
  const agent = String(req.headers['user-agent'] ?? '').slice(0, 200);
  const ok = await verifier(motDePasse, u?.mdp_hash ?? await (factice ??= hacher('factice'))); // temps constant
  const trace = (r: string) => q('INSERT INTO connexions(utilisateur_id,resultat,ip,agent) VALUES($1,$2,$3,$4)', [u?.id ?? null, r, req.ip, agent]);
  if (!u || !ok || !u.actif || u.verrou) {
    if (u && !u.verrou && !ok) await q(`UPDATE utilisateurs SET echecs=CASE WHEN echecs>=4 THEN 0 ELSE echecs+1 END,
      verrouille_jusqua=CASE WHEN echecs>=4 THEN now()+interval '15 minutes' END WHERE id=$1`, [u.id]);
    await trace(u?.verrou ? 'compte verrouillé' : 'échec');
    throw new Erreur(401, 'Identifiant ou mot de passe incorrect, ou compte temporairement verrouillé');
  }
  await q('UPDATE utilisateurs SET echecs=0, verrouille_jusqua=NULL WHERE id=$1', [u.id]);
  const j = jeton();
  await q('INSERT INTO sessions(jeton_hash,utilisateur_id,ip,agent,expire_le) VALUES($1,$2,$3,$4,now()+make_interval(hours=>$5))', [sha(j), u.id, req.ip, agent, DUREE_H]);
  await trace('succès');
  res.cookie(COOKIE, j, { httpOnly: true, sameSite: 'strict', secure: config.prod, path: '/', maxAge: DUREE_H * 3600e3 });
  const s = (await sessionDepuisCookie(`${COOKIE}=${j}`))!; req.u = s.u; req.mfaOk = false;
  res.json(etat(req));
});
auth.use(session);
auth.get('/moi', (req, res) => { res.json(etat(req)); });
auth.post('/deconnexion', async (req, res) => {
  await q('DELETE FROM sessions WHERE jeton_hash=$1', [req.jetonHash]); res.clearCookie(COOKIE, { path: '/' }); res.json({ ok: true });
});
auth.post('/2fa/preparer', async (req, res) => {
  if (req.u.totp_actif) throw new Erreur(409, 'La double authentification est déjà active');
  const s = secretTotp();
  await q('UPDATE utilisateurs SET totp_secret=$2 WHERE id=$1 AND NOT totp_actif', [req.u.id, chiffrer(s)]);
  const uri = `otpauth://totp/${encodeURIComponent('Kinshasa Vigie:' + req.u.identifiant)}?secret=${s}&issuer=${encodeURIComponent('Kinshasa Vigie')}`;
  res.json({ secret: s, qr: await QR.toDataURL(uri, { margin: 1, width: 220 }) });
});
auth.post('/2fa/verifier', limite, async (req, res) => {
  const { code } = lire(z.object({ code: z.string().regex(/^\d{6}$/, '6 chiffres attendus') }), req.body);
  const r = await un('SELECT totp_secret,totp_dernier_pas FROM utilisateurs WHERE id=$1', [req.u.id]);
  if (!r?.totp_secret) throw new Erreur(400, 'Double authentification non préparée');
  const pas = verifierTotp(dechiffrer(r.totp_secret), code, r.totp_dernier_pas);
  // Mise à jour conditionnelle : un même code ne peut pas servir deux fois, même en parallèle.
  const maj = pas && await un('UPDATE utilisateurs SET totp_actif=true, totp_dernier_pas=$2 WHERE id=$1 AND coalesce(totp_dernier_pas,0)<$2 RETURNING id', [req.u.id, pas]);
  if (!maj) { await q('INSERT INTO connexions(utilisateur_id,resultat,ip) VALUES($1,$2,$3)', [req.u.id, 'échec 2FA', req.ip]); throw new Erreur(401, 'Code incorrect ou expiré'); }
  await q('UPDATE sessions SET mfa_ok=true WHERE jeton_hash=$1', [req.jetonHash]);
  if (!req.u.totp_actif) await journaliser(req, '2fa.activation');
  req.mfaOk = true; req.u.totp_actif = true; res.json(etat(req));
});
auth.post('/mot-de-passe', limite, async (req, res) => {
  if (mfaRequise(req.u) && !req.mfaOk) throw new Erreur(403, 'Double authentification requise');
  const b = lire(z.object({ actuel: z.string().max(128), nouveau: mdpFort }), req.body);
  const r = await un('SELECT mdp_hash FROM utilisateurs WHERE id=$1', [req.u.id]);
  if (!await verifier(b.actuel, r.mdp_hash)) throw new Erreur(400, 'Mot de passe actuel incorrect');
  if (b.actuel === b.nouveau) throw new Erreur(400, 'Le nouveau mot de passe doit être différent');
  await q('UPDATE utilisateurs SET mdp_hash=$2, doit_changer_mdp=false WHERE id=$1', [req.u.id, await hacher(b.nouveau)]);
  await q('DELETE FROM sessions WHERE utilisateur_id=$1 AND jeton_hash<>$2', [req.u.id, req.jetonHash]);
  deconnecterSockets(req.u.id); await journaliser(req, 'motdepasse.changement');
  req.u.doit_changer_mdp = false; res.json(etat(req));
});
auth.get('/connexions', async (req, res) => {
  res.json(await q('SELECT resultat,ip,agent,le FROM connexions WHERE utilisateur_id=$1 ORDER BY id DESC LIMIT 30', [req.u.id]));
});
