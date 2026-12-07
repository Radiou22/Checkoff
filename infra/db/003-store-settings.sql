CREATE TABLE IF NOT EXISTS store_logos (
    id text PRIMARY KEY,
    png bytea NOT NULL
);

CREATE TABLE IF NOT EXISTS store_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    name text NOT NULL,
    address text NOT NULL,
    tax_id text NOT NULL,
    logo_id text REFERENCES store_logos (id)
);
