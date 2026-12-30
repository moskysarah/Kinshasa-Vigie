import { Router } from 'express';
import PDF from 'pdfkit';
import ecrireXlsx from 'write-excel-file/node';
import { z } from 'zod';
import { q, tx, un } from './db.js';
import { idNum, journaliser, lire, roles } from './commun.js';
import { Erreur, perimetre, type Utilisateur } from './droits.js';
import { notifier, signaler } from './notifications.js';

export const rapports = Router();
rapports.use(roles('gouverneur', 'bourgmestre', 'chef_quartier', 'police', 'service_national'));
const PORTEE = { gouverneur: 'province', bourgmestre: 'commune', chef_quartier: 'quartier', police: 'police', service_national: 'service_national', admin: '' };
export const LIB_PORTEE: Record<string, string> = { quartier: 'Bilan de quartier', commune: 'Rapport communal consolidé', province: 'Rapport provincial consolidé', police: 'Rapport de police', service_national: 'Rapport d’assainissement' };

function visibles(u: Utilisateur, p: unknown[]) {
  const v = (x: unknown) => `$${p.push(x)}`;
  switch (u.role) {
    case 'gouverneur': return "(r.portee='province' OR (r.statut='transmis' AND r.portee IN ('commune','police','service_national')))";
    case 'bourgmestre': { const c = v(u.commune_id); return `r.commune_id=${c} AND (r.portee='commune' OR (r.portee='quartier' AND r.statut='transmis'))`; }
    case 'chef_quartier': return `r.portee='quartier' AND r.quartier_id=${v(u.quartier_id)}`;
    case 'police': case 'service_national': return `r.portee='${u.role}'` + (u.commune_id ? ` AND r.commune_id=${v(u.commune_id)}` : '');
    default: return 'FALSE';
  }
}
const periode = z.object({ periodicite: z.enum(['quotidien', 'hebdomadaire', 'mensuel']), debut: z.iso.date(), fin: z.iso.date() })
  .refine(b => b.fin >= b.debut && (Date.parse(b.fin) - Date.parse(b.debut)) / 864e5 <= 92, 'période invalide (92 jours au maximum)');

export async function bilan(u: Utilisateur, debut: string, fin: string) {
  const p: unknown[] = [debut, fin], w = perimetre(u, p), D = `i.declare_le>=$1::date AND i.declare_le<$2::date+1`;
  const zone = u.role === 'chef_quartier' || u.role === 'bourgmestre' || u.commune_id ? ['quartiers', 'quartier_id'] : ['communes', 'commune_id'];
  const ps: unknown[] = [debut, fin];
  const src = u.role === 'bourgmestre' ? `r.portee='quartier' AND r.commune_id=$${ps.push(u.commune_id)}` : u.role === 'gouverneur' ? "r.portee IN ('commune','police','service_national')" : null;
  const [t, avant, cat, zones, ops, sources] = await Promise.all([
    un(`SELECT count(*) enregistres, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus, count(*) FILTER (WHERE i.statut='rejete') rejetes,
      count(*) FILTER (WHERE i.statut NOT IN ('resolu','cloture','rejete')) non_resolus, count(*) FILTER (WHERE i.statut NOT IN ('resolu','cloture','rejete') AND echeance<now()) en_retard,
      count(*) FILTER (WHERE gravite=4) critiques, round((avg(extract(epoch FROM resolu_le-declare_le))/3600)::numeric,1) delai_moyen_h, count(*) FILTER (WHERE i.demo) demo FROM incidents i WHERE ${D} AND ${w}`, p),
    un(`SELECT count(*) enregistres, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus FROM incidents i WHERE i.declare_le>=$1::date-($2::date-$1::date+1) AND i.declare_le<$1::date AND ${w}`, p),
    q(`SELECT g.libelle nom, count(*) enregistres, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus, count(*) FILTER (WHERE i.statut NOT IN ('resolu','cloture','rejete')) non_resolus FROM incidents i JOIN categories g ON g.code=i.categorie WHERE ${D} AND ${w} GROUP BY 1 ORDER BY 2 DESC`, p),
    q(`SELECT z.nom, count(*) enregistres, count(*) FILTER (WHERE i.statut IN ('resolu','cloture')) resolus, count(*) FILTER (WHERE i.statut NOT IN ('resolu','cloture','rejete')) non_resolus FROM incidents i JOIN ${zone[0]} z ON z.id=i.${zone[1]} WHERE ${D} AND ${w} GROUP BY 1 ORDER BY 1`, p),
    q(`SELECT v.service, count(*) total, count(*) FILTER (WHERE v.statut='terminee') terminees, count(*) FILTER (WHERE v.statut='en_cours') en_cours, count(*) FILTER (WHERE v.statut='planifiee') planifiees, count(*) FILTER (WHERE v.statut='annulee') annulees
      FROM interventions v JOIN incidents i ON i.id=v.incident_id WHERE v.prevue_le>=$1::date AND v.prevue_le<$2::date+1 AND ${w} GROUP BY 1 ORDER BY 1`, p),
    src ? q(`SELECT r.id, r.portee, coalesce(k.nom,c.nom,'Ville de Kinshasa') zone, r.debut, r.fin, r.difficultes, r.besoins, r.recommandations FROM rapports r LEFT JOIN communes c ON c.id=r.commune_id LEFT JOIN quartiers k ON k.id=r.quartier_id
      WHERE r.statut='transmis' AND r.debut>=$1::date AND r.fin<=$2::date AND ${src} ORDER BY 3`, ps) : []]);
  return { totaux: t, precedent: avant, categories: cat, zones, operations: ops, sources, niveau: zone[0] };
}
rapports.get('/', async (req, res) => {
  const { page } = lire(z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }), req.query), p: unknown[] = [], w = visibles(req.u, p);
  const de = `FROM rapports r JOIN utilisateurs u ON u.id=r.auteur_id LEFT JOIN communes c ON c.id=r.commune_id LEFT JOIN quartiers k ON k.id=r.quartier_id WHERE ${w}`;
  res.json({ total: (await un(`SELECT count(*) n ${de}`, p)).n, page, parPage: 20, liste: await q(`SELECT r.id,r.portee,r.periodicite,r.debut,r.fin,r.statut,r.demo,r.cree_le,r.transmis_le,r.auteur_id,u.nom auteur,c.nom commune,k.nom quartier,r.statistiques->'totaux' totaux ${de} ORDER BY coalesce(r.transmis_le,r.cree_le) DESC LIMIT 20 OFFSET ${(page - 1) * 20}`, p) });
});
rapports.get('/apercu', async (req, res) => { const b = lire(periode, req.query); res.json(await bilan(req.u, b.debut, b.fin)); });
const texte = z.string().trim().max(5000).default('');
rapports.post('/', async (req, res) => {
  const b = lire(periode, req.body), t = lire(z.object({ difficultes: texte, besoins: texte, recommandations: texte }), req.body);
  const r = await un('INSERT INTO rapports(portee,commune_id,quartier_id,periodicite,debut,fin,difficultes,besoins,recommandations,statistiques,auteur_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id',
    [PORTEE[req.u.role], req.u.commune_id, req.u.quartier_id, b.periodicite, b.debut, b.fin, t.difficultes, t.besoins, t.recommandations, await bilan(req.u, b.debut, b.fin), req.u.id]);
  await journaliser(req, 'rapport.creation', String(r.id)); res.status(201).json(r);
});
async function charger(u: Utilisateur, id: unknown) {
  const p: unknown[] = [lire(idNum, id)];
  const r = await un(`SELECT r.*,u.nom auteur,c.nom commune,k.nom quartier FROM rapports r JOIN utilisateurs u ON u.id=r.auteur_id LEFT JOIN communes c ON c.id=r.commune_id LEFT JOIN quartiers k ON k.id=r.quartier_id WHERE r.id=$1 AND ${visibles(u, p)}`, p);
  if (!r) throw new Erreur(404, 'Rapport introuvable'); return r;
}
rapports.get('/:id', async (req, res) => { const r = await charger(req.u, req.params.id); res.json({ ...r, modifiable: r.statut === 'brouillon' && r.auteur_id === req.u.id }); });
rapports.put('/:id', async (req, res) => {
  const t = lire(z.object({ difficultes: texte, besoins: texte, recommandations: texte }), req.body), r = await charger(req.u, req.params.id);
  const ok = await un("UPDATE rapports SET difficultes=$2,besoins=$3,recommandations=$4 WHERE id=$1 AND statut='brouillon' AND auteur_id=$5 RETURNING id", [r.id, t.difficultes, t.besoins, t.recommandations, req.u.id]);
  if (!ok) throw new Erreur(409, 'Un rapport transmis ne peut plus être modifié'); res.json({ ok: true });
});
rapports.post('/:id/transmettre', async (req, res) => {
  const r = await charger(req.u, req.params.id);
  if (r.auteur_id !== req.u.id) throw new Erreur(403, 'Seul l’auteur peut transmettre ce rapport');
  const stats = await bilan(req.u, r.debut, r.fin);
  const ids = await tx(async c => {
    const ok = await un("UPDATE rapports SET statut='transmis',transmis_le=now(),statistiques=$2 WHERE id=$1 AND statut='brouillon' RETURNING id", [r.id, stats], c);
    if (!ok) throw new Erreur(409, 'Rapport déjà transmis');
    await journaliser(req, 'rapport.transmission', String(r.id), undefined, c);
    const dest = r.portee === 'quartier' ? await q("SELECT id FROM utilisateurs WHERE actif AND role='bourgmestre' AND commune_id=$1", [r.commune_id], c)
      : r.portee === 'province' ? [] : await q("SELECT id FROM utilisateurs WHERE actif AND role='gouverneur'", [], c);
    return notifier(dest.map(d => d.id), { type: 'rapport', titre: `${LIB_PORTEE[r.portee]} reçu`, message: `${r.quartier ?? r.commune ?? 'Ville de Kinshasa'}, du ${dateFr(r.debut)} au ${dateFr(r.fin)}`, lien: `/rapports/${r.id}` }, c);
  });
  signaler(ids); res.json({ ok: true });
});
const dateFr = (d: string) => d.slice(0, 10).split('-').reverse().join('/');
const SERVICE: Record<string, string> = { police: 'Opérations policières', service_national: 'Opérations d’assainissement', commune: 'Opérations des services communaux' };
const tot = (s: any): [string, string | number][] => [['Incidents enregistrés', s.totaux.enregistres], ['Incidents résolus', s.totaux.resolus], ['Incidents non résolus', s.totaux.non_resolus], ['Signalements rejetés', s.totaux.rejetes],
  ['Incidents en retard', s.totaux.en_retard], ['Incidents critiques', s.totaux.critiques], ['Délai moyen de résolution (h)', s.totaux.delai_moyen_h ?? 'non disponible'], ['Enregistrés, période précédente', s.precedent.enregistres], ['Résolus, période précédente', s.precedent.resolus]];
const entete = (r: any) => `${r.quartier ? `Quartier ${r.quartier}, commune de ${r.commune}` : r.commune ? `Commune de ${r.commune}` : 'Ville-province de Kinshasa'}`;

rapports.get('/:id/pdf', async (req, res) => {
  const r = await charger(req.u, req.params.id), s = r.statistiques; await journaliser(req, 'rapport.export_pdf', String(r.id));
  res.type('pdf').set('Content-Disposition', `attachment; filename="rapport-${r.portee}-${r.debut}-${r.id}.pdf"`);
  const d = new PDF({ size: 'A4', margin: 50, bufferPages: true, info: { Title: LIB_PORTEE[r.portee], Author: 'Kinshasa Vigie' } }); d.pipe(res);
  const L = d.page.width - 100, place = (h: number) => { if (d.y + h > d.page.height - 70) d.addPage(); };
  d.rect(0, 0, d.page.width, 92).fill('#141a38'); d.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text('KINSHASA VIGIE', 50, 28);
  d.font('Helvetica').fontSize(11).text(LIB_PORTEE[r.portee], 50, 54);
  d.fillColor('#111827').font('Helvetica-Bold').fontSize(14).text(entete(r), 50, 112);
  d.font('Helvetica').fontSize(10).fillColor('#374151').text(`Période : du ${dateFr(r.debut)} au ${dateFr(r.fin)} (${r.periodicite})   |   Auteur : ${r.auteur}   |   Statut : ${r.statut}`);
  if (r.portee === 'police') d.fillColor('#b91c1c').font('Helvetica-Bold').text('CONFIDENTIEL : diffusion restreinte');
  if (r.demo || s.totaux.demo) d.fillColor('#b45309').font('Helvetica-Bold').text('Ce rapport contient des données de démonstration.');
  const titre = (t: string) => { place(60); d.moveDown(1).fillColor('#1e3a8a').font('Helvetica-Bold').fontSize(12).text(t, 50); d.moveDown(.4); };
  const table = (cols: string[], lignes: (string | number)[][], lg: number[]) => {
    const ligne = (v: (string | number)[], gras: boolean) => {
      d.font(gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5);
      const h = Math.max(...v.map((t, i) => d.heightOfString(String(t), { width: L * lg[i] - 8 }))) + 8; place(h);
      const y = d.y; let x = 50; if (gras) d.rect(50, y, L, h).fill('#e5e9f5'); d.fillColor('#111827');
      v.forEach((t, i) => { d.text(String(t), x + 4, y + 4, { width: L * lg[i] - 8, align: i ? 'right' : 'left' }); x += L * lg[i]; });
      d.moveTo(50, y + h).lineTo(50 + L, y + h).lineWidth(.5).stroke('#d1d5db'); d.x = 50; d.y = y + h;
    };
    ligne(cols, true); lignes.length ? lignes.forEach(l => ligne(l, false)) : d.fontSize(9.5).font('Helvetica').text('Aucune donnée sur la période', 54, d.y + 4);
  };
  titre('Synthèse'); table(['Indicateur', 'Valeur'], tot(s), [.7, .3]);
  titre('Par catégorie'); table(['Catégorie', 'Enregistrés', 'Résolus', 'Non résolus'], s.categories.map((c: any) => [c.nom, c.enregistres, c.resolus, c.non_resolus]), [.46, .18, .18, .18]);
  if (r.portee !== 'quartier') { titre(s.niveau === 'quartiers' ? 'Par quartier' : 'Par commune'); table(['Zone', 'Enregistrés', 'Résolus', 'Non résolus'], s.zones.map((c: any) => [c.nom, c.enregistres, c.resolus, c.non_resolus]), [.46, .18, .18, .18]); }
  titre('Opérations'); table(['Service', 'Total', 'Terminées', 'En cours', 'Planifiées'], s.operations.map((o: any) => [SERVICE[o.service], o.total, o.terminees, o.en_cours, o.planifiees]), [.4, .15, .15, .15, .15]);
  for (const [t, v] of [['Difficultés rencontrées', r.difficultes], ['Besoins matériels et humains', r.besoins], ['Recommandations', r.recommandations]]) { titre(t); d.font('Helvetica').fontSize(10).fillColor('#111827').text(v || 'Non renseigné', { width: L }); }
  if (s.sources?.length) { titre('Remontées des rapports reçus'); for (const x of s.sources) { place(50); d.font('Helvetica-Bold').fontSize(10).fillColor('#111827').text(`${x.zone} (${LIB_PORTEE[x.portee]})`); d.font('Helvetica').fontSize(9.5).text(`Difficultés : ${x.difficultes || 'non renseigné'}\nBesoins : ${x.besoins || 'non renseigné'}\nRecommandations : ${x.recommandations || 'non renseigné'}`, { width: L }); d.moveDown(.5); } }
  const { count } = d.bufferedPageRange();
  for (let i = 0; i < count; i++) { d.switchToPage(i); d.page.margins.bottom = 0; d.font('Helvetica').fontSize(8).fillColor('#6b7280').text(`Rapport n° ${r.id}   |   Page ${i + 1} / ${count}`, 50, d.page.height - 36, { width: L, align: 'center', lineBreak: false }); }
  d.end();
});
rapports.get('/:id/xlsx', async (req, res) => {
  const r = await charger(req.u, req.params.id), s = r.statistiques; await journaliser(req, 'rapport.export_xlsx', String(r.id));
  const H = (v: string) => ({ value: v, fontWeight: 'bold' as const, backgroundColor: '#141a38', textColor: '#ffffff' });
  const cel = (v: any) => ({ value: v ?? '', wrap: typeof v === 'string' });
  const f = (sheet: string, cols: string[], lignes: any[][], lg: number[]) => ({ sheet, data: [cols.map(H), ...lignes.map(l => l.map(cel))], columns: lg.map(width => ({ width })), stickyRowsCount: 1 });
  const num = [36, 14, 14, 14];
  const buf = await (ecrireXlsx as any)([
    f('Synthèse', ['Indicateur', 'Valeur'], [['Rapport', LIB_PORTEE[r.portee]], ['Zone', entete(r)], ['Période', `du ${dateFr(r.debut)} au ${dateFr(r.fin)}`], ['Statut', r.statut], ...(r.portee === 'police' ? [['Diffusion', 'CONFIDENTIEL']] : []), ...(r.demo || s.totaux.demo ? [['Attention', 'Contient des données de démonstration']] : []),
      ...tot(s), ['Difficultés rencontrées', r.difficultes || 'Non renseigné'], ['Besoins matériels et humains', r.besoins || 'Non renseigné'], ['Recommandations', r.recommandations || 'Non renseigné']], [38, 70]),
    f('Catégories', ['Catégorie', 'Enregistrés', 'Résolus', 'Non résolus'], s.categories.map((c: any) => [c.nom, c.enregistres, c.resolus, c.non_resolus]), num),
    f('Zones', [s.niveau === 'quartiers' ? 'Quartier' : 'Commune', 'Enregistrés', 'Résolus', 'Non résolus'], s.zones.map((c: any) => [c.nom, c.enregistres, c.resolus, c.non_resolus]), num),
    f('Opérations', ['Service', 'Total', 'Terminées', 'En cours', 'Planifiées', 'Annulées'], s.operations.map((o: any) => [SERVICE[o.service], o.total, o.terminees, o.en_cours, o.planifiees, o.annulees]), [36, 12, 12, 12, 12, 12]),
    ...(s.sources?.length ? [f('Rapports reçus', ['Zone', 'Difficultés', 'Besoins', 'Recommandations'], s.sources.map((x: any) => [x.zone, x.difficultes, x.besoins, x.recommandations]), [24, 50, 50, 50])] : [])]).toBuffer();
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', `attachment; filename="rapport-${r.portee}-${r.debut}-${r.id}.xlsx"`).send(buf);
});
