ALTER TABLE loyalty_cards ADD COLUMN first_name text, ADD COLUMN last_name text;

CREATE TABLE loyalty_card_aliases (
    code text PRIMARY KEY,
    card_id uuid NOT NULL REFERENCES loyalty_cards ON DELETE CASCADE
);

-- Les cartes historiques partageant une adresse restent lisibles avec leur ancien code.
CREATE TEMP TABLE duplicate_loyalty_cards ON COMMIT DROP AS
SELECT id, code, canonical_id FROM (
    SELECT id, code, first_value(id) OVER (PARTITION BY lower(btrim(email)) ORDER BY code) AS canonical_id
    FROM loyalty_cards
) cards
WHERE id <> canonical_id;

INSERT INTO loyalty_card_aliases (code, card_id)
SELECT code, canonical_id FROM duplicate_loyalty_cards;

UPDATE sales
SET loyalty_id = duplicates.canonical_id
FROM duplicate_loyalty_cards duplicates
WHERE loyalty_id = duplicates.id;

DELETE FROM loyalty_cards USING duplicate_loyalty_cards duplicates
WHERE loyalty_cards.id = duplicates.id;

UPDATE loyalty_cards SET email = lower(btrim(email));
CREATE UNIQUE INDEX loyalty_cards_email_unique ON loyalty_cards (lower(btrim(email)));

ALTER TABLE deliveries ADD COLUMN recipient_email text;
