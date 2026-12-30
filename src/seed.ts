// Données de DÉMONSTRATION (fictives, marquées demo=true). À ne jamais lancer en production.
import { config } from './config.js';
import { hacher, motDePasseTemporaire, reference } from './crypto.js';
import { pool, q, tx } from './db.js';
import { migrer } from './migrate.js';
import { bilan } from './rapports.js';
if (config.prod) { console.error('Refusé : NODE_ENV=production'); process.exit(1); }
await migrer();
if ((await q('SELECT 1 FROM utilisateurs WHERE demo LIMIT 1')).length) { console.error('Les données de démonstration existent déjà.'); process.exit(1); }
let g = 20261; const al = () => { g = (g * 1103515245 + 12345) % 2147483648; return g / 2147483648; };
const pick = <T>(a: T[]) => a[Math.floor(al() * a.length)];
const mdp = process.env.DEMO_PASSWORD || motDePasseTemporaire(), h = await hacher(mdp);
const slug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
const TITRES: Record<string, string[]> = {
  insecurite: ['Vol à l’arraché signalé', 'Bagarre près du marché', 'Cambriolage signalé', 'Attroupement suspect la nuit'], embouteillage: ['Carrefour bloqué', 'Stationnement anarchique', 'Camion en panne sur la chaussée'],
  insalubrite: ['Dépotoir sauvage', 'Bac à ordures débordant', 'Déchets sur la voie publique'], assainissement: ['Caniveau bouché', 'Eaux usées stagnantes', 'Collecteur obstrué'], inondation: ['Rue inondée après la pluie', 'Maisons menacées par les eaux'],
  route: ['Nid-de-poule dangereux', 'Chaussée affaissée', 'Tête d’érosion en progression'], eclairage: ['Lampadaires en panne', 'Avenue sans éclairage'], infrastructure: ['Pont piéton endommagé', 'Mur d’école fissuré'], incendie: ['Départ de feu dans un entrepôt', 'Incendie d’un étal'], autre: ['Arbre tombé sur la voie', 'Câble électrique au sol'] };
const poids = ['insecurite', 'insecurite', 'insecurite', 'embouteillage', 'insalubrite', 'insalubrite', 'insalubrite', 'assainissement', 'assainissement', 'inondation', 'inondation', 'route', 'route', 'eclairage', 'eclairage', 'infrastructure', 'incendie', 'autre'];
await tx(async c => {
  const communes = await q('SELECT id,nom FROM communes ORDER BY nom', [], c), quartiers = await q('SELECT id,commune_id,nom,ST_X(centre) lon,ST_Y(centre) lat FROM quartiers ORDER BY id', [], c);
  const cats = Object.fromEntries((await q('SELECT * FROM categories', [], c)).map(x => [x.code, x]));
  const user = async (id: string, nom: string, role: string, co: number | null = null, qu: number | null = null) => (await q('INSERT INTO utilisateurs(identifiant,nom,mdp_hash,role,commune_id,quartier_id,demo,doit_changer_mdp) VALUES($1,$2,$3,$4,$5,$6,true,false) RETURNING id', [id, nom, h, role, co, qu], c))[0].id as string;
  await user('demo.admin', 'Administrateur (démo)', 'admin'); const gouv = await user('demo.gouverneur', 'Gouverneur (démo)', 'gouverneur');
  const pnc = await user('demo.police', 'Police, supervision (démo)', 'police'), sn = await user('demo.service-national', 'Service national (démo)', 'service_national');
  const bourg: Record<number, string> = {}, chef: Record<number, string> = {}, eq: Record<string, number[]> = { police: [], service_national: [] };
  const equipe = async (s: string, nom: string, co: number | null) => (await q('INSERT INTO equipes(service,commune_id,nom,effectif,demo) VALUES($1,$2,$3,$4,true) RETURNING id', [s, co, nom, 4 + Math.floor(al() * 9)], c))[0].id;
  for (let i = 1; i <= 6; i++) { eq.police.push(await equipe('police', `Unité démo P${i}`, null)); eq.service_national.push(await equipe('service_national', `Équipe démo A${i}`, null)); }
  for (const x of communes) { bourg[x.id] = await user(`demo.bourgmestre.${slug(x.nom)}`, `Bourgmestre de ${x.nom} (démo)`, 'bourgmestre', x.id); eq[x.id] = [await equipe('commune', `Travaux ${x.nom} (démo)`, x.id)]; }
  for (const k of quartiers) { const co = communes.find(x => x.id === k.commune_id)!; chef[k.id] = await user(`demo.chef.${slug(co.nom)}.${slug(k.nom)}`, `Chef de quartier ${k.nom}, ${co.nom} (démo)`, 'chef_quartier', co.id, k.id); }
  const DELAI = [0, 168, 72, 24, 4], chaud = ['Kimbanseke', 'Masina', 'Limete', 'Ngaliema', 'Kalamu'].map(n => communes.find(x => x.nom === n)!.id);
  for (let n = 0; n < 420; n++) {
    const code = pick(poids), cat = cats[code]; let k = pick(quartiers); if (al() < .35) k = pick(quartiers.filter(x => chaud.includes(x.commune_id)));
    const age = Math.pow(al(), 1.15) * 60 * 24, dec = new Date(Date.now() - age * 36e5), r = al(), gr = r < .28 ? 1 : r < .72 ? 2 : r < .93 ? 3 : 4;
    const mur = age / DELAI[gr], a = al();
    const st = mur < .25 ? pick(['nouveau', 'nouveau', 'en_attente', 'confirme']) : a < .07 ? 'rejete' : mur > 1.2 && a < .86 ? pick(['resolu', 'cloture', 'cloture', 'cloture']) : pick(['en_attente', 'confirme', 'assigne', 'en_cours', 'en_cours', 'resolu']);
    const duree = DELAI[gr] * (.25 + al() * 1.0), resolu = ['resolu', 'cloture'].includes(st) ? new Date(Math.min(Date.now() - 36e5 * .2, +dec + duree * 36e5)) : null;
    const canal = al() < .7 ? 'citoyen' : 'agent', pilote = cat.service === 'police' ? pnc : cat.service === 'service_national' ? sn : bourg[k.commune_id];
    const statut = canal === 'agent' && ['nouveau', 'en_attente'].includes(st) ? 'confirme' : st;
    const [i] = await q(`INSERT INTO incidents(reference,titre,description,categorie,service,commune_id,quartier_id,position,gravite,statut,motif_rejet,canal,cree_par,responsable_id,echeance,escalade,demo,declare_le,resolu_le,cloture_le,maj_le,retard_notifie)
      VALUES($1,$2,$3,$4,$5,$6,$7,ST_SetSRID(ST_MakePoint($8,$9),4326),$10,$11,$12,$13,$14,$15,$16,$17,true,$18,$19,$20,$21,$22) RETURNING id`,
      [reference(), pick(TITRES[code]), `Signalement fictif créé pour la démonstration (quartier ${k.nom}). Aucune valeur opérationnelle.`, code, cat.service, k.commune_id, k.id, k.lon + (al() - .5) * .006, k.lat + (al() - .5) * .006, gr, statut,
        statut === 'rejete' ? 'Signalement non confirmé après vérification sur place.' : null, canal, canal === 'agent' ? chef[k.id] : null, ['nouveau', 'en_attente'].includes(statut) ? null : pilote, new Date(+dec + DELAI[gr] * 36e5), gr >= 3, dec, resolu, statut === 'cloture' ? resolu : null, resolu ?? dec, age > 48 + DELAI[gr]], c);
    const hist = async (s0: string | null, s1: string, le: Date, u: string | null, com: string | null = null) => q('INSERT INTO incident_historique(incident_id,utilisateur_id,action,ancien_statut,nouveau_statut,commentaire,le) VALUES($1,$2,$3,$4,$5,$6,$7)', [i.id, u, s0 ? 'Changement de statut' : 'Signalement enregistré', s0, s1, com, le], c);
    const fin = +(resolu ?? new Date()), t = (f: number) => new Date(+dec + (fin - +dec) * f), debut = canal === 'agent' ? 'confirme' : 'nouveau'; await hist(null, debut, dec, canal === 'agent' ? chef[k.id] : null);
    let prec = debut; const chemin = statut === 'rejete' ? ['rejete'] : ['confirme', 'assigne', 'en_cours', 'resolu', 'cloture'].slice(0, ['confirme', 'assigne', 'en_cours', 'resolu', 'cloture'].indexOf(statut) + 1);
    if (statut === 'en_attente') chemin.push('en_attente');
    for (const [j, s] of chemin.filter(s => s !== debut).entries()) { await hist(prec, s, t(Math.min(1, .2 + j * .25)), s === 'confirme' || s === 'rejete' ? chef[k.id] : pilote, s === 'rejete' ? 'Signalement non confirmé après vérification sur place.' : null); prec = s; }
    if (['assigne', 'en_cours', 'resolu', 'cloture'].includes(statut)) await q('INSERT INTO interventions(incident_id,service,equipe_id,statut,consignes,prevue_le,debut_le,fin_le,compte_rendu,evaluation,cree_par,demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true)',
      [i.id, cat.service, pick(eq[cat.service === 'commune' ? k.commune_id : cat.service]), statut === 'assigne' ? 'planifiee' : statut === 'en_cours' ? 'en_cours' : 'terminee', 'Consigne de démonstration.', statut === 'assigne' ? new Date(Date.now() + al() * 9 * 864e5) : t(.6), statut === 'assigne' ? null : t(.6), resolu, resolu ? 'Compte rendu fictif : intervention réalisée.' : null, statut === 'cloture' ? 3 + Math.floor(al() * 3) : null, pilote], c);
    if (age < 72 && !['cloture', 'rejete'].includes(statut)) { const svc = cat.service === 'police' ? [pnc] : cat.service === 'service_national' ? [sn] : [];
      for (const u of new Set([chef[k.id], bourg[k.commune_id], ...svc, ...(gr >= 3 ? [gouv] : [])])) await q("INSERT INTO notifications(utilisateur_id,incident_id,type,urgente,titre,message,lien,le) SELECT $1,i.id,'signalement',$3,$4,i.titre,'/incidents/'||i.id,i.declare_le FROM incidents i WHERE i.id=$2", [u, i.id, gr >= 3, `${cat.libelle} : ${k.nom}, ${communes.find(x => x.id === k.commune_id)!.nom}`], c); }
  }
  const [n] = await q("INSERT INTO instructions(auteur_id,objet,contenu,prioritaire,demo,le) VALUES($1,'[Démo] Curage préventif des caniveaux','Exemple fictif d’instruction : planifier le curage des caniveaux avant les fortes pluies et rendre compte des besoins en matériel.',true,true,now()-interval '1 day') RETURNING id", [gouv], c);
  await q("INSERT INTO instruction_destinataires SELECT $1,id,CASE WHEN commune_id%3=0 THEN now()-interval '5 hours' END,CASE WHEN commune_id%6=0 THEN 'Réponse fictive : planning en préparation.' END FROM utilisateurs WHERE role='bourgmestre'", [n.id], c);
});
// Rapports de la semaine écoulée, calculés sur les données ci-dessus
const j = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const auteurs = await q("SELECT * FROM utilisateurs WHERE demo AND (role IN ('bourgmestre','police','service_national') OR (role='chef_quartier' AND quartier_id%2=0)) ORDER BY CASE role WHEN 'chef_quartier' THEN 0 ELSE 1 END, commune_id");
for (const [n, u] of auteurs.entries()) {
  if (u.role === 'bourgmestre' && n % 3 === 0) continue;
  await q("INSERT INTO rapports(portee,commune_id,quartier_id,periodicite,debut,fin,difficultes,besoins,recommandations,statistiques,statut,auteur_id,demo,transmis_le) VALUES($1,$2,$3,'hebdomadaire',$4,$5,$6,$7,$8,$9,'transmis',$10,true,now()-make_interval(mins=>$11))",
    [{ bourgmestre: 'commune', chef_quartier: 'quartier' }[u.role as string] ?? u.role, u.commune_id, u.quartier_id, j(7), j(1), '[Démo] Accès difficile à certaines avenues après la pluie.', '[Démo] Pelles, bottes et un véhicule de transport.', '[Démo] Programmer un passage hebdomadaire.', await bilan(u, j(7), j(1)), u.id, 30 + n * 7]);
}
console.log(`\nDonnées de démonstration créées.\nComptes : demo.admin, demo.gouverneur, demo.police, demo.service-national, demo.bourgmestre.gombe, demo.chef.gombe.commerce…\nMot de passe commun : ${process.env.DEMO_PASSWORD ? '(valeur de DEMO_PASSWORD)' : mdp}`);
await pool.end();
