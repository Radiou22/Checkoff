-- Suppression d'un article par l'administrateur : les lignes de vente figent déjà le nom, la
-- marque, le prix et la TVA. La clé étrangère vers catalog, table du service articles, empêcherait
-- de retirer un article déjà vendu ; l'historique des ventes reste lisible sans elle.
ALTER TABLE sale_lines DROP CONSTRAINT sale_lines_gencod_fkey;
