import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { MulterError } from 'multer';
import { config } from './config.js';
import { q } from './db.js';
import { auth, complete, session } from './auth.js';
import { Erreur } from './droits.js';
import { publique } from './public.js';
import { incidents } from './incidents.js';
import { equipes, interventions } from './interventions.js';
import { tableaux } from './tableaux.js';
import { rapports } from './rapports.js';
import { instructions } from './instructions.js';
import { notifications } from './notifications.js';
import { admin } from './admin.js';

export function creerApp() {
  const app = express(); app.set('trust proxy', config.proxy); app.disable('x-powered-by');
  app.use(helmet({
    // OpenStreetMap exige un en-tête Referer pour servir ses tuiles
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' }, crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org'], styleSrc: ["'self'", "'unsafe-inline'"], connectSrc: ["'self'", 'ws:', 'wss:'], fontSrc: ["'self'", 'data:'], upgradeInsecureRequests: config.prod ? [] : null } } }));
  app.get('/api/sante', async (_r, res) => { await q('SELECT 1'); res.json({ ok: true }); });
  // CSRF : toute écriture doit provenir de l'application (en-tête personnalisé + origine)
  app.use('/api', (req, _r, n) => {
    if (!['GET', 'HEAD'].includes(req.method) && (req.headers['x-kv'] !== '1' || (req.headers.origin && req.headers.origin !== config.origine))) throw new Erreur(403, 'Origine de la requête refusée');
    n();
  });
  app.use('/api', express.json({ limit: '200kb' }), (_q, r, n) => { r.set('Cache-Control', 'no-store'); n(); });
  app.use('/api/public', publique); app.use('/api/auth', auth);
  app.use('/api', session, complete);
  app.use('/api/incidents', incidents); app.use('/api/interventions', interventions); app.use('/api/equipes', equipes);
  app.use('/api/rapports', rapports); app.use('/api/instructions', instructions); app.use('/api/notifications', notifications);
  app.use('/api/admin', admin); app.use('/api/pilotage', tableaux);
  app.use('/api', () => { throw new Erreur(404, 'Ressource inconnue'); });
  const web = path.resolve(import.meta.dirname, '../../web/dist');
  if (fs.existsSync(web)) { app.use(express.static(web, { maxAge: '1h' })); app.get('/{*chemin}', (_q, r) => { r.sendFile(path.join(web, 'index.html')); }); }
  app.use((e: any, _q: Request, res: Response, _n: NextFunction) => {
    if (e instanceof Erreur) { res.status(e.code).json({ erreur: e.message }); return; }
    if (e instanceof MulterError) { res.status(400).json({ erreur: e.code === 'LIMIT_FILE_SIZE' ? 'Photo trop lourde (8 Mo au maximum)' : '5 photos au maximum' }); return; }
    if (e.status >= 400 && e.status < 500) { res.status(e.status).json({ erreur: 'Requête invalide' }); return; }
    console.error(e); res.status(500).json({ erreur: 'Erreur interne, réessayez' });
  });
  return app;
}
