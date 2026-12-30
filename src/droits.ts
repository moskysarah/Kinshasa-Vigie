/** RBAC : unique endroit où sont définis le périmètre de données et les actions permises. */
export type Role = 'admin' | 'gouverneur' | 'bourgmestre' | 'chef_quartier' | 'police' | 'service_national';
export type Statut = 'nouveau' | 'en_attente' | 'confirme' | 'assigne' | 'en_cours' | 'resolu' | 'cloture' | 'rejete';
export interface Utilisateur {
  id: string; identifiant: string; nom: string; role: Role; commune_id: number | null; quartier_id: number | null;
  commune?: string; quartier?: string; doit_changer_mdp: boolean; totp_actif: boolean; demo: boolean;
}
export class Erreur extends Error { constructor(public code: number, m: string) { super(m); } }

/** Fragment SQL limitant la table incidents (alias donné) au périmètre de l'utilisateur. */
export function perimetre(u: Utilisateur, params: unknown[], a = 'i'): string {
  const p = (v: unknown) => `$${params.push(v)}`;
  switch (u.role) {
    case 'gouverneur': return 'TRUE';
    case 'bourgmestre': return `${a}.commune_id = ${p(u.commune_id)}`;
    case 'chef_quartier': return `${a}.quartier_id = ${p(u.quartier_id)}`;
    case 'police': case 'service_national':
      return `${a}.service = '${u.role}'` + (u.commune_id ? ` AND ${a}.commune_id = ${p(u.commune_id)}` : '');
    default: return 'FALSE'; // l'administrateur gère les comptes, pas les incidents
  }
}
/** Service opérationnel dirigé par cet utilisateur. */
export const serviceDe = (u: Utilisateur) =>
  u.role === 'police' ? 'police' : u.role === 'service_national' ? 'service_national' : u.role === 'bourgmestre' ? 'commune' : null;
/** Le détail opérationnel de la police n'est visible que par la police. */
export const voitOperations = (u: Utilisateur, service: string) => service !== 'police' || u.role === 'police';

export const TRANSITIONS: Record<Statut, Statut[]> = {
  nouveau: ['en_attente', 'confirme', 'rejete'], en_attente: ['confirme', 'rejete'],
  confirme: ['rejete'], assigne: [], en_cours: [],       // assigne / en_cours / resolu : pilotés par l'intervention
  resolu: ['cloture', 'confirme'], cloture: [], rejete: ['en_attente'],
};
export function transitionsPermises(u: Utilisateur, i: { statut: Statut; service: string }): Statut[] {
  const pilote = serviceDe(u) === i.service;
  return TRANSITIONS[i.statut].filter(vers => {
    if (i.statut === 'resolu') return pilote || (i.service !== 'police' && ['chef_quartier', 'bourgmestre'].includes(u.role));
    if (i.statut === 'rejete') return pilote || u.role === 'bourgmestre';
    return pilote || u.role === 'chef_quartier';
  });
}
export const peutAssigner = (u: Utilisateur, i: { statut: Statut; service: string }) => serviceDe(u) === i.service && i.statut === 'confirme';
