-- Adresse de facturation facultative du client, proposée par la caisse à l'émission d'une
-- facture. La facture garde sa propre copie : modifier la carte ne change pas les factures émises.
ALTER TABLE loyalty_cards
    ADD COLUMN billing_address text
    CHECK (billing_address IS NULL OR char_length(billing_address) BETWEEN 1 AND 240);
