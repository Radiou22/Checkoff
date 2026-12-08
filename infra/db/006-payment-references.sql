-- Référence de paiement : générée par le service payment pour chaque tentative, recopiée dans la
-- vente par la caisse et imprimée sur le ticket et la facture.
ALTER TABLE payment_attempts ADD COLUMN reference text;
UPDATE payment_attempts
SET reference = 'PAY-' || upper(substr(replace(id::text, '-', ''), 1, 12));
ALTER TABLE payment_attempts ALTER COLUMN reference SET NOT NULL;
CREATE UNIQUE INDEX payment_attempts_reference ON payment_attempts (reference);

-- Ventes déjà payées : leur instantané reçoit la référence du paiement accepté.
UPDATE sales s
SET payment = s.payment || jsonb_build_object('reference', p.reference)
FROM payment_attempts p
WHERE p.sale_id = s.id AND p.accepted AND p.voided_at IS NULL AND s.payment IS NOT NULL;
