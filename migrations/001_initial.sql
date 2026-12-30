-- KINSHASA VIGIE : schéma initial (PostgreSQL 16 + PostGIS)
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TYPE role_utilisateur AS ENUM ('admin','gouverneur','bourgmestre','chef_quartier','police','service_national');
CREATE TYPE service_code AS ENUM ('police','service_national','commune');
CREATE TYPE statut_incident AS ENUM ('nouveau','en_attente','confirme','assigne','en_cours','resolu','cloture','rejete');
CREATE TYPE statut_intervention AS ENUM ('planifiee','en_cours','terminee','annulee');

CREATE TABLE communes (
  id serial PRIMARY KEY,
  nom text NOT NULL UNIQUE,
  centre geometry(Point,4326) NOT NULL,
  limites geometry(MultiPolygon,4326),          -- à importer depuis une source officielle
  position_approximative boolean NOT NULL DEFAULT true
);
CREATE TABLE quartiers (
  id serial PRIMARY KEY,
  commune_id int NOT NULL REFERENCES communes(id),
  nom text NOT NULL,
  centre geometry(Point,4326) NOT NULL,
  position_approximative boolean NOT NULL DEFAULT true,
  UNIQUE (commune_id, nom)
);
CREATE INDEX ON quartiers USING gist (centre);

CREATE TABLE categories (
  code text PRIMARY KEY,
  libelle text NOT NULL,
  service service_code NOT NULL,
  couche text NOT NULL CHECK (couche IN ('insecurite','insalubrite','inondation','infrastructure')),
  ordre int NOT NULL
);

CREATE TABLE utilisateurs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifiant text NOT NULL UNIQUE,
  nom text NOT NULL,
  mdp_hash text NOT NULL,
  role role_utilisateur NOT NULL,
  commune_id int REFERENCES communes(id),
  quartier_id int REFERENCES quartiers(id),
  actif boolean NOT NULL DEFAULT true,
  doit_changer_mdp boolean NOT NULL DEFAULT true,
  totp_secret text,                              -- chiffré AES-256-GCM
  totp_actif boolean NOT NULL DEFAULT false,
  totp_dernier_pas bigint,                       -- anti-rejeu
  echecs int NOT NULL DEFAULT 0,
  verrouille_jusqua timestamptz,
  demo boolean NOT NULL DEFAULT false,
  cree_le timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rattachement CHECK (
    (role = 'bourgmestre' AND commune_id IS NOT NULL AND quartier_id IS NULL) OR
    (role = 'chef_quartier' AND commune_id IS NOT NULL AND quartier_id IS NOT NULL) OR
    (role IN ('police','service_national') AND quartier_id IS NULL) OR
    (role IN ('admin','gouverneur') AND commune_id IS NULL AND quartier_id IS NULL))
);

CREATE TABLE sessions (
  jeton_hash text PRIMARY KEY,
  utilisateur_id uuid NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  mfa_ok boolean NOT NULL DEFAULT false,
  ip text, agent text,
  cree_le timestamptz NOT NULL DEFAULT now(),
  vue_le timestamptz NOT NULL DEFAULT now(),
  expire_le timestamptz NOT NULL
);
CREATE INDEX ON sessions (utilisateur_id);

CREATE TABLE connexions (
  id bigserial PRIMARY KEY,
  utilisateur_id uuid REFERENCES utilisateurs(id) ON DELETE CASCADE,
  resultat text NOT NULL, ip text, agent text,
  le timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  titre text NOT NULL,
  description text NOT NULL,
  categorie text NOT NULL REFERENCES categories(code),
  service service_code NOT NULL,
  commune_id int NOT NULL REFERENCES communes(id),
  quartier_id int NOT NULL REFERENCES quartiers(id),
  position geometry(Point,4326) NOT NULL,
  position_precise boolean NOT NULL DEFAULT true, -- false = centre du quartier
  gravite smallint NOT NULL CHECK (gravite BETWEEN 1 AND 4),
  statut statut_incident NOT NULL DEFAULT 'nouveau',
  motif_rejet text,
  canal text NOT NULL CHECK (canal IN ('citoyen','agent')),
  cree_par uuid REFERENCES utilisateurs(id),
  responsable_id uuid REFERENCES utilisateurs(id),
  doublon_de uuid REFERENCES incidents(id),
  echeance timestamptz NOT NULL,
  retard_notifie boolean NOT NULL DEFAULT false,
  escalade boolean NOT NULL DEFAULT false,
  demo boolean NOT NULL DEFAULT false,
  declare_le timestamptz NOT NULL DEFAULT now(),
  resolu_le timestamptz,
  cloture_le timestamptz,
  maj_le timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rejet_justifie CHECK (statut <> 'rejete' OR length(motif_rejet) >= 10)
);
CREATE INDEX ON incidents USING gist (position);
CREATE INDEX ON incidents (commune_id, statut);
CREATE INDEX ON incidents (quartier_id, statut);
CREATE INDEX ON incidents (service, statut);
CREATE INDEX ON incidents (declare_le);
CREATE INDEX ON incidents USING gin (titre gin_trgm_ops);

CREATE TABLE incident_historique (
  id bigserial PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  utilisateur_id uuid REFERENCES utilisateurs(id),
  action text NOT NULL,
  ancien_statut statut_incident, nouveau_statut statut_incident,
  commentaire text,
  confidentiel boolean NOT NULL DEFAULT false,
  le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON incident_historique (incident_id);

CREATE TABLE equipes (
  id serial PRIMARY KEY,
  service service_code NOT NULL,
  commune_id int REFERENCES communes(id),
  nom text NOT NULL,
  effectif int NOT NULL CHECK (effectif > 0),
  active boolean NOT NULL DEFAULT true,
  demo boolean NOT NULL DEFAULT false,
  CHECK (service <> 'commune' OR commune_id IS NOT NULL)
);

CREATE TABLE interventions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  service service_code NOT NULL,
  equipe_id int NOT NULL REFERENCES equipes(id),
  statut statut_intervention NOT NULL DEFAULT 'planifiee',
  consignes text,
  prevue_le timestamptz NOT NULL,
  debut_le timestamptz, fin_le timestamptz,
  compte_rendu text,
  evaluation smallint CHECK (evaluation BETWEEN 1 AND 5),
  evaluation_commentaire text,
  cree_par uuid REFERENCES utilisateurs(id),
  demo boolean NOT NULL DEFAULT false,
  cree_le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON interventions (service, statut);
CREATE UNIQUE INDEX une_intervention_active ON interventions (incident_id) WHERE statut IN ('planifiee','en_cours');

CREATE TABLE pieces_jointes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('signalement','avant','apres')),
  fichier text NOT NULL,
  ajoute_par uuid REFERENCES utilisateurs(id),
  le timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id bigserial PRIMARY KEY,
  utilisateur_id uuid NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  incident_id uuid REFERENCES incidents(id) ON DELETE CASCADE,
  type text NOT NULL,                            -- signalement, statut, retard, hausse, rapport, instruction
  urgente boolean NOT NULL DEFAULT false,
  titre text NOT NULL, message text NOT NULL, lien text,
  lue_le timestamptz, traitee_le timestamptz,
  le timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notifications (utilisateur_id, le DESC);

CREATE TABLE instructions (
  id serial PRIMARY KEY,
  auteur_id uuid NOT NULL REFERENCES utilisateurs(id),
  objet text NOT NULL, contenu text NOT NULL,
  prioritaire boolean NOT NULL DEFAULT false,
  demo boolean NOT NULL DEFAULT false,
  le timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE instruction_destinataires (
  instruction_id int NOT NULL REFERENCES instructions(id) ON DELETE CASCADE,
  utilisateur_id uuid NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  accuse_le timestamptz, reponse text,
  PRIMARY KEY (instruction_id, utilisateur_id)
);

CREATE TABLE rapports (
  id serial PRIMARY KEY,
  portee text NOT NULL CHECK (portee IN ('quartier','commune','province','police','service_national')),
  commune_id int REFERENCES communes(id),
  quartier_id int REFERENCES quartiers(id),
  periodicite text NOT NULL CHECK (periodicite IN ('quotidien','hebdomadaire','mensuel')),
  debut date NOT NULL, fin date NOT NULL CHECK (fin >= debut),
  difficultes text NOT NULL DEFAULT '', besoins text NOT NULL DEFAULT '', recommandations text NOT NULL DEFAULT '',
  statistiques jsonb NOT NULL,                   -- figées à la transmission
  statut text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon','transmis')),
  auteur_id uuid NOT NULL REFERENCES utilisateurs(id),
  demo boolean NOT NULL DEFAULT false,
  cree_le timestamptz NOT NULL DEFAULT now(),
  transmis_le timestamptz
);

CREATE TABLE parametres (cle text PRIMARY KEY, valeur int NOT NULL, libelle text NOT NULL);

CREATE TABLE journal (
  id bigserial PRIMARY KEY,
  utilisateur_id uuid,
  action text NOT NULL, cible text, details jsonb, ip text,
  le timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION journal_immuable() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'Le journal est en ajout seul'; END $$;
CREATE TRIGGER journal_protege BEFORE UPDATE OR DELETE ON journal FOR EACH ROW EXECUTE FUNCTION journal_immuable();

INSERT INTO categories VALUES
 ('insecurite','Insécurité','police','insecurite',1),
 ('embouteillage','Embouteillage','police','infrastructure',2),
 ('insalubrite','Insalubrité et dépotoir sauvage','service_national','insalubrite',3),
 ('assainissement','Assainissement','service_national','insalubrite',4),
 ('inondation','Inondation','service_national','inondation',5),
 ('route','Route dégradée','commune','infrastructure',6),
 ('eclairage','Éclairage public','commune','infrastructure',7),
 ('infrastructure','Infrastructure publique dégradée','commune','infrastructure',8),
 ('incendie','Incendie','commune','infrastructure',9),
 ('autre','Autre incident urbain','commune','infrastructure',10);

INSERT INTO parametres VALUES
 ('gravite_min_gouverneur',3,'Gravité minimale remontée au Gouverneur (1 à 4)'),
 ('delai_g4_h',4,'Délai de traitement, gravité critique (heures)'),
 ('delai_g3_h',24,'Délai de traitement, gravité élevée (heures)'),
 ('delai_g2_h',72,'Délai de traitement, gravité moyenne (heures)'),
 ('delai_g1_h',168,'Délai de traitement, gravité faible (heures)'),
 ('seuil_rouge',5,'Incidents confirmés actifs pour une zone rouge'),
 ('seuil_orange',2,'Incidents confirmés actifs pour une zone orange'),
 ('hausse_min',5,'Signalements en 24 h à partir desquels une hausse peut être signalée');
