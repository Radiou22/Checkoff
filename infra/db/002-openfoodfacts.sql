ALTER TABLE catalog
    ALTER COLUMN unit_price_cents DROP NOT NULL,
    ALTER COLUMN vat_rate_bps DROP NOT NULL,
    ADD COLUMN source text CHECK (source = 'openfoodfacts');

CREATE TABLE open_food_facts (
    gencod text PRIMARY KEY CHECK (gencod ~ '^[0-9]{8,14}$'),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    brand text CHECK (length(brand) BETWEEN 1 AND 120),
    category text CHECK (length(category) BETWEEN 1 AND 120),
    quantity text CHECK (length(quantity) BETWEEN 1 AND 120),
    details jsonb,
    fetched_at timestamptz
);

ALTER TABLE catalog ADD CONSTRAINT catalog_open_food_facts_pricing
    CHECK (source IS NOT NULL OR (unit_price_cents IS NOT NULL AND vat_rate_bps IS NOT NULL));
