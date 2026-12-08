-- Clôtures de caisse : une par fermeture d'une caisse par son caissier. La période va de la
-- clôture précédente de ce caissier (ou du début de la journée du magasin) jusqu'à la fermeture.
-- Les cumuls sont calculés par le job runner (file closing-report), puis le rapport est envoyé.
CREATE TABLE IF NOT EXISTS register_closings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cashier_id uuid NOT NULL,
  cashier_username text NOT NULL,
  opened_at timestamptz NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  sales_count integer,
  item_count integer,
  net_cents integer,
  vat_cents integer,
  total_cents integer,
  vat_breakdown jsonb,
  by_method jsonb,
  generated_at timestamptz,
  sent_at timestamptz,
  worker_instance text,
  CHECK (opened_at <= closed_at)
);

CREATE INDEX IF NOT EXISTS register_closings_cashier ON register_closings (cashier_id, closed_at DESC);

-- Le rapport d'une caisse lit les ventes payées de son caissier sur la période.
CREATE INDEX IF NOT EXISTS sales_cashier_paid ON sales (cashier_id, paid_at) WHERE paid_at IS NOT NULL;
