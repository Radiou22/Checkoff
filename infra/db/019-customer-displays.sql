-- Afficheurs client : le téléphone d'un client, appairé à la caisse d'un caissier par QR code,
-- montre les articles qui passent et le total. Le jeton n'est gardé qu'en empreinte SHA-256.
CREATE TABLE customer_displays (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    cashier_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    last_seen_at timestamptz
);

CREATE INDEX customer_displays_cashier ON customer_displays (cashier_id) WHERE revoked_at IS NULL;
