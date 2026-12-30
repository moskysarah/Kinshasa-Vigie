import path from 'node:path';
import { config as charger } from 'dotenv';
charger({ path: [path.resolve('.env'), path.resolve('../.env')], quiet: true });
const requis = (n: string) => { const v = process.env[n]; if (!v) throw new Error(`Variable d'environnement manquante : ${n}`); return v; };
export const config = {
  db: requis('DATABASE_URL'),
  cle: Buffer.from(requis('APP_KEY'), 'hex'),
  port: Number(process.env.PORT ?? 4000),
  origine: process.env.APP_ORIGIN ?? 'http://localhost:4000',
  prod: process.env.NODE_ENV === 'production',
  mfaRoles: (process.env.MFA_ROLES || 'admin,gouverneur,police').split(',').map(s => s.trim()),
  proxy: Number(process.env.TRUST_PROXY ?? 0),
  uploads: path.resolve(process.env.UPLOAD_DIR ?? './uploads'),
};
if (config.cle.length !== 32) throw new Error('APP_KEY doit contenir 64 caractères hexadécimaux (openssl rand -hex 32)');
