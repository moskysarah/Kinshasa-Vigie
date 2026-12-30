import http from 'node:http';
import { Server } from 'socket.io';
import { creerApp } from './app.js';
import { mfaRequise, sessionDepuisCookie } from './auth.js';
import { config } from './config.js';
import { migrer } from './migrate.js';
import { brancher } from './notifications.js';
import { planifier } from './taches.js';
await migrer();
const serveur = http.createServer(creerApp());
const io = new Server(serveur, { serveClient: false, allowRequest: (req, cb) => cb(null, !req.headers.origin || req.headers.origin === config.origine) });
io.use(async (s, n) => {
  const r = await sessionDepuisCookie(s.request.headers.cookie).catch(() => null);
  if (!r || (mfaRequise(r.u) && !r.mfaOk) || r.u.doit_changer_mdp) return n(new Error('non autorisé'));
  s.join(`u:${r.u.id}`); n();
});
brancher(io); planifier();
serveur.listen(config.port, () => console.log(`Kinshasa Vigie : ${config.origine} (port ${config.port})`));
