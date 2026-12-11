-- Impression des tickets sur l'imprimante thermique d'un poste de caisse (docs/impression-tickets.md).
-- Un agent d'impression tourne sur le poste : il s'authentifie avec le jeton de son imprimante,
-- dont seule l'empreinte SHA-256 est gardée. Le jeton n'est montré qu'une fois, à la création.
CREATE TABLE printers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    token_hash bytea NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    last_seen_at timestamptz
);
CREATE UNIQUE INDEX printers_active_name ON printers (lower(name)) WHERE revoked_at IS NULL;

-- File durable des impressions : le flux SSE de l'agent ne fait que le prévenir, et une
-- reconnexion rattrape les travaux en attente. `sent` : contenu téléchargé par l'agent, résultat
-- pas encore reçu.
CREATE TABLE print_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id uuid NOT NULL REFERENCES sales (id),
    printer_id uuid NOT NULL REFERENCES printers (id),
    kind text NOT NULL CHECK (kind IN ('ticket', 'duplicate')),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sent', 'printed', 'failed')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    error text CHECK (error IS NULL OR char_length(error) BETWEEN 1 AND 200),
    requested_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz,
    finished_at timestamptz
);
-- Une seule impression originale par vente : un rejeu de requête ne produit pas deux tickets ;
-- les suivantes sont des duplicatas.
CREATE UNIQUE INDEX print_jobs_one_original ON print_jobs (sale_id) WHERE kind = 'ticket';
CREATE INDEX print_jobs_waiting ON print_jobs (printer_id, created_at)
    WHERE state IN ('pending', 'sent');
