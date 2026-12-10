-- Gestion des comptes par l'administrateur.
-- Le compte administrateur créé au premier démarrage est marqué built_in : il ne peut être ni
-- supprimé, ni désactivé, ni privé de ses droits. Un seul compte porte ce marqueur.
ALTER TABLE accounts ADD COLUMN built_in boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX accounts_single_built_in ON accounts (built_in) WHERE built_in;

-- Les ventes gardent la référence de leur caissier : un compte supprimé est seulement marqué,
-- et son nom d'utilisateur redevient disponible pour un nouveau compte.
ALTER TABLE accounts ADD COLUMN deleted_at timestamptz;
ALTER TABLE accounts DROP CONSTRAINT accounts_username_key;
CREATE UNIQUE INDEX accounts_username_live ON accounts (username) WHERE deleted_at IS NULL;
