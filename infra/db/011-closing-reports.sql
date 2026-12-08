-- Rapports de clôture de caisse : un par journée du magasin, calculé par le job runner (file
-- closing-report) à partir des ventes payées, puis envoyé par mail par le service receipt.
CREATE TABLE IF NOT EXISTS closing_reports (
  business_date date PRIMARY KEY,
  sales_count integer NOT NULL,
  item_count integer NOT NULL,
  net_cents integer NOT NULL,
  vat_cents integer NOT NULL,
  total_cents integer NOT NULL,
  vat_breakdown jsonb NOT NULL,
  by_method jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  worker_instance text
);

-- Le rapport lit les ventes payées d'une journée : index partiel sur la date de paiement.
CREATE INDEX IF NOT EXISTS sales_paid ON sales (paid_at) WHERE paid_at IS NOT NULL;
