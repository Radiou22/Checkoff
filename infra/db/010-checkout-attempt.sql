-- Demande de paiement d'un encaissement en cours (mode et montant présenté), enregistrée en même
-- temps que le panier est figé et avant tout appel au paiement ou au stock : un rejeu avec un autre
-- mode ou un autre montant est refusé tant que la vente n'est pas close ou libérée par un refus confirmé.
ALTER TABLE sales ADD COLUMN checkout_attempt jsonb;
