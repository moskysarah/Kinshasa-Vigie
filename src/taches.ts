import { q, tx, un } from './db.js';
import { destinataires, notifier, signaler } from './notifications.js';
import { parametres } from './commun.js';
/** Alertes de retard : une seule fois par incident (réarmée si la gravité change). */
export async function controlerRetards() {
  const ids = await tx(async c => {
    const l = await q("UPDATE incidents SET retard_notifie=true WHERE id IN (SELECT id FROM incidents WHERE NOT retard_notifie AND echeance<now() AND statut NOT IN ('resolu','cloture','rejete') LIMIT 200 FOR UPDATE SKIP LOCKED) RETURNING *", [], c);
    const tous: string[] = [];
    for (const i of l) tous.push(...await notifier(await destinataires(i, c), { type: 'retard', urgente: i.gravite >= 3, incident_id: i.id, titre: `Retard d’intervention : ${i.reference}`, message: i.titre, lien: `/incidents/${i.id}` }, c));
    return tous;
  });
  signaler(ids); return ids.length;
}
/** Hausse inhabituelle : volume sur 24 h au moins double de la moyenne des 7 jours précédents. Statistique, sans décision automatique. */
export async function controlerHausses() {
  const p = await parametres();
  const l = await q(`SELECT i.commune_id, c.nom commune, g.libelle, g.service, count(*) FILTER (WHERE declare_le>now()-interval '24 hours') j, count(*) FILTER (WHERE declare_le<=now()-interval '24 hours')/7.0 moyenne
    FROM incidents i JOIN communes c ON c.id=i.commune_id JOIN categories g ON g.code=i.categorie WHERE declare_le>now()-interval '8 days' AND statut<>'rejete' GROUP BY 1,2,3,4
    HAVING count(*) FILTER (WHERE declare_le>now()-interval '24 hours') >= GREATEST($1, 2.0*count(*) FILTER (WHERE declare_le<=now()-interval '24 hours')/7.0)`, [p.hausse_min]);
  for (const h of l) {
    const titre = `Hausse inhabituelle : ${h.libelle}, ${h.commune}`;
    if (await un("SELECT 1 FROM notifications WHERE type='hausse' AND titre=$1 AND le>now()-interval '24 hours'", [titre])) continue;
    const ids = (await q("SELECT id FROM utilisateurs WHERE actif AND (role='gouverneur' OR (role='bourgmestre' AND commune_id=$1) OR (role::text=$2 AND (commune_id IS NULL OR commune_id=$1)))", [h.commune_id, h.service])).map(r => r.id);
    signaler(await tx(c => notifier(ids, { type: 'hausse', urgente: true, titre, message: `${h.j} signalements en 24 h, contre ${Number(h.moyenne).toFixed(1).replace('.', ',')} par jour en moyenne`, lien: '/carte' }, c)));
  }
}
export function planifier() {
  const garder = (f: () => Promise<unknown>) => () => { f().catch(e => console.error('Tâche planifiée :', e)); };
  const lancer = [garder(controlerRetards), garder(controlerHausses), garder(() => q("DELETE FROM sessions WHERE expire_le<now()"))];
  lancer.forEach(f => f()); setInterval(lancer[0], 60e3); setInterval(lancer[1], 10 * 60e3); setInterval(lancer[2], 3600e3);
}
