import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as _s, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
const scrypt = (m: string, sel: Buffer) => new Promise<Buffer>((ok, ko) =>
  _s(m, sel, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? ko(e) : ok(k)));
export async function hacher(mdp: string) { const s = randomBytes(16); return `${s.toString('hex')}:${(await scrypt(mdp, s)).toString('hex')}`; }
export async function verifier(mdp: string, h: string) {
  const [s, k] = h.split(':'); return timingSafeEqual(await scrypt(mdp, Buffer.from(s, 'hex')), Buffer.from(k, 'hex'));
}
export const jeton = () => randomBytes(32).toString('base64url');
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LISIBLE = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
/** Numéro de suivi non devinable : 50 bits d'aléa. */
export const reference = () => { const s = [...randomBytes(10)].map(b => LISIBLE[b & 31]).join(''); return `KV-${s.slice(0, 5)}-${s.slice(5)}`; };
export const motDePasseTemporaire = () => [...randomBytes(16)].map(b => LISIBLE[b & 31]).join('').replace(/(.{4})(?=.)/g, '$1-');

export function chiffrer(t: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', config.cle, iv);
  return Buffer.concat([iv, c.update(t, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}
export function dechiffrer(t: string) {
  const b = Buffer.from(t, 'base64'), d = createDecipheriv('aes-256-gcm', config.cle, b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16)); return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8');
}
// TOTP (RFC 6238, SHA-1, 6 chiffres, 30 s)
export const secretTotp = () => [...randomBytes(32)].map(b => B32[b & 31]).join('');
export function codeTotp(secret: string, pas: number) {
  let bits = ''; for (const c of secret) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  const cle = Buffer.from(bits.match(/.{8}/g)!.map(b => parseInt(b, 2)));
  const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(pas));
  const h = createHmac('sha1', cle).update(m).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Renvoie le pas de temps accepté (à mémoriser contre le rejeu), ou null. */
export function verifierTotp(secret: string, code: string, dernier: number | null) {
  const p = Math.floor(Date.now() / 30000);
  for (const pas of [p, p - 1, p + 1]) if (pas > (dernier ?? 0) && codeTotp(secret, pas) === code) return pas;
  return null;
}
