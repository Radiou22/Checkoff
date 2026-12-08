-- Frontières des microservices : chaque service ne lit et n'écrit que les tables qu'il possède.
-- users : accounts, sessions. articles : catalog, catalog_revision, open_food_facts.
-- stock : inventory, stock_movements. payment : payment_attempts.
-- api (caisse) : sales, sale_lines, loyalty_cards, invoices, deliveries, store_settings, store_logos.

-- Le paiement accepté est recopié dans la vente au moment de l'encaissement : la caisse n'a plus
-- à lire payment_attempts, qui appartient au service de paiement.
ALTER TABLE sales ADD COLUMN payment jsonb;
UPDATE sales s
SET payment = jsonb_build_object(
    'method', p.method,
    'amountCents', p.amount_cents,
    'tenderedCents', p.tendered_cents,
    'changeCents', p.change_cents,
    'processedAt', to_char(p.processed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
FROM payment_attempts p
WHERE p.sale_id = s.id AND p.accepted;

-- Compensation : un paiement accepté est annulé si le stock manque au moment de le décrémenter.
-- Un seul paiement accepté et non annulé par vente.
ALTER TABLE payment_attempts ADD COLUMN voided_at timestamptz;
DROP INDEX one_accepted_payment;
CREATE UNIQUE INDEX one_accepted_payment ON payment_attempts (sale_id)
    WHERE accepted AND voided_at IS NULL;

-- Le service articles initialise le stock avant de valider sa propre transaction : la clé
-- étrangère vers catalog, table d'un autre service, interdirait cet ordre. Le service stock
-- crée la ligne de façon idempotente, une ligne orpheline reste à zéro et sera réutilisée.
ALTER TABLE inventory DROP CONSTRAINT inventory_gencod_fkey;

-- Sortie de stock d'une vente : la clé primaire rend la décrémentation idempotente, une vente
-- rejouée après une coupure ne retire pas deux fois ses articles.
CREATE TABLE stock_movements (
    sale_id uuid PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
);
