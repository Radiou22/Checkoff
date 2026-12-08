-- Reprise d'un encaissement interrompu.
-- La caisse fige le panier dès que l'encaissement démarre : tant que la vente n'est pas payée ou
-- que l'encaissement n'a pas été abandonné sans effet, ses lignes ne changent plus.
ALTER TABLE sales ADD COLUMN checkout_started_at timestamptz;

-- Le service stock garde les lignes sorties pour chaque vente : un rejeu dont les lignes diffèrent
-- est refusé au lieu de clôturer une vente qui ne correspond pas au stock retiré.
ALTER TABLE stock_movements ADD COLUMN lines jsonb;
