-- Le service payment ne traite plus que la carte (prestataire simulé). Les espèces sont réglées
-- par la caisse, sans référence de paiement : les ventes en espèces déjà payées la perdent.
UPDATE sales
SET payment = jsonb_set(payment, '{reference}', 'null'::jsonb)
WHERE payment ->> 'method' = 'cash';
