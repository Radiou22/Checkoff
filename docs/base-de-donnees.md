# Base de données

PostgreSQL 17 est la base principale. `infra/db/001-init.sql` crée le schéma et le catalogue de démonstration au premier démarrage du volume Docker. Les migrations suivantes (`002` à `017`) sont appliquées au démarrage de chaque service, une seule fois, sous verrou consultatif (`pg_advisory_xact_lock`) et avec un suivi dans `schema_migrations` : plusieurs réplicas peuvent démarrer en même temps.

Chaque table appartient à un seul service, qui est le seul à la lire et à l’écrire (voir [Architecture](architecture.md)). La migration `005-service-boundaries.sql` a fixé ces frontières :

- `sales.payment` reçoit une copie du paiement accepté au moment de l’encaissement : l’API ne lit plus `payment_attempts`, qui appartient au service payment. Les ventes déjà payées ont été complétées depuis leurs paiements.
- `payment_attempts.voided_at` marque un paiement annulé par compensation. L’index `one_accepted_payment` ne compte plus que les paiements acceptés et non annulés.
- `inventory` n’a plus de clé étrangère vers `catalog` : le service articles demande le stock initial avant de valider sa propre transaction. La création est idempotente, une ligne orpheline reste à zéro et sera réutilisée.
- `stock_movements` enregistre une ligne par vente sortie du stock, avec les lignes sorties : rejouer la sortie ne décrémente pas deux fois, et le contrôle de disponibilité d’une vente déjà sortie passe si ses lignes sont les mêmes ; sinon le service répond `409 stock_exit_mismatch`.

La migration `007-article-deletion.sql` retire la clé étrangère de `sale_lines` vers `catalog` : un article peut être supprimé par l’administrateur, les ventes passées gardent leurs lignes figées. La migration `008-card-payments.sql` retire la référence des ventes réglées en espèces, désormais réglées par la caisse et non par le service payment. La migration `009-checkout-resumption.sql` ajoute `sales.checkout_started_at`, qui fige le panier pendant un encaissement en cours ou à reprendre, et `stock_movements.lines`, qui garde les lignes sorties pour chaque vente. La migration `010-checkout-attempt.sql` ajoute `sales.checkout_attempt`, la demande de paiement de l’encaissement en cours. La migration `011-closing-reports.sql` crée `closing_reports`, un rapport de clôture par journée du magasin, et l’index partiel `sales_paid` sur la date de paiement des ventes payées, lu par le calcul du rapport. La migration `012-register-closings.sql` crée `register_closings`, une ligne par clôture de caisse (caissier, période, cumuls, envoi), et l’index partiel `sales_cashier_paid` sur les ventes payées d’un caissier.

La migration `013-loyalty-cards.sql` rattache chaque carte de fidélité à un client et à une seule adresse :

- `loyalty_cards.first_name` et `loyalty_cards.last_name` portent le nom du client. Elles restent vides pour les cartes créées avant la migration.
- Les cartes qui partageaient une adresse (sans tenir compte de la casse ni des espaces) sont fusionnées dans celle qui a le plus petit code. Les autres codes deviennent des alias dans `loyalty_card_aliases` : une carte déjà distribuée reste lisible à la caisse. Leurs ventes sont rattachées à la carte conservée.
- Les adresses sont normalisées (minuscules, sans espaces autour), puis l’index unique `loyalty_cards_email_unique` interdit deux cartes pour la même adresse.
- `deliveries.recipient_email` enregistre l’adresse à laquelle un justificatif a été demandé.

La migration `014-weighed-articles.sql` ajoute `catalog.sold_by_weight` et `sale_lines.sold_by_weight` (faux par défaut). Pour un article vendu au poids, `unit_price_cents` est le prix au kilo, et la quantité d’une ligne comme le stock (`inventory.on_hand`) sont en grammes. Le total d’une ligne est le prix au kilo multiplié par le poids, arrondi au centime. La ligne garde le mode de vente de l’article au moment de la vente, comme son prix : modifier l’article ne change pas les ventes passées.

La migration `015-account-management.sql` prépare la gestion des comptes par l’administrateur :

- `accounts.built_in` marque le compte administrateur créé au premier démarrage. Il ne peut être ni supprimé, ni désactivé, ni privé de ses droits. L’index partiel `accounts_single_built_in` garantit qu’un seul compte porte ce marqueur. Sur une base plus ancienne, le service users le pose au démarrage sur l’administrateur nommé `ADMIN_USERNAME`.
- `accounts.deleted_at` marque un compte supprimé : les ventes gardent la référence de leur caissier. La contrainte d’unicité de `username` devient l’index partiel `accounts_username_live`, limité aux comptes non supprimés : le nom d’un compte supprimé peut servir à un nouveau compte.

La migration `016-store-roles.sql` élargit la contrainte `accounts_role_check` aux huit rôles du magasin : `admin` (patron), `manager` (gérant), `head_cashier` (chef de caisse), `cashier`, `department_manager` (chef de rayon), `stock_keeper` (gestionnaire des stocks), `front_desk` (accueil) et `accountant` (comptable). Les comptes existants gardent leur rôle.

La migration `017-loyalty-billing-address.sql` ajoute `loyalty_cards.billing_address`, l’adresse de facturation facultative du client (240 caractères au plus). La caisse la propose avec le nom de la carte quand elle prépare une facture. La facture en garde sa propre copie dans `invoices` : modifier ou effacer l’adresse de la carte ne change pas les factures déjà émises.

La migration `006-payment-references.sql` ajoute `payment_attempts.reference` (unique, de la forme `PAY-` suivi de 12 caractères hexadécimaux). Les tentatives existantes reçoivent une référence dérivée de leur identifiant, et les ventes déjà payées la reçoivent dans `sales.payment`.

## Schéma

```mermaid
erDiagram
  accounts ||--o{ sessions : "ouvre"
  accounts ||--o{ sales : "encaisse"
  loyalty_cards |o--o{ sales : "identifie"
  loyalty_cards ||--o{ loyalty_card_aliases : "ancien code de"
  catalog ||..|| inventory : "même GENCOD, sans clé étrangère"
  catalog ||..o{ sale_lines : "vendu dans, sans clé étrangère"
  sales ||--o{ sale_lines : "contient"
  sales ||--o{ payment_attempts : "reçoit"
  sales ||--o| invoices : "facturée par"
  sales ||--o{ deliveries : "envoyée par"

  accounts {
    uuid id PK
    text username UK
    text role "admin ou cashier"
    boolean active
    bytea salt
    bytea password_hash "scrypt"
  }
  sessions {
    uuid id PK "jti du JWT"
    uuid account_id FK
    timestamptz expires_at
  }
  catalog {
    text gencod PK "8 à 14 chiffres"
    text name
    text brand
    text category
    integer unit_price_cents "null si importé et non configuré"
    integer vat_rate_bps "null si importé et non configuré"
    text source "openfoodfacts ou null"
    text image_url "photo Open Food Facts ou null"
  }
  catalog_revision {
    boolean singleton PK
    bigint revision
  }
  inventory {
    text gencod PK,FK
    integer on_hand
  }
  open_food_facts {
    text gencod PK
    text name
    text brand
    text category
    text quantity
    jsonb details
    timestamptz fetched_at
  }
  loyalty_cards {
    uuid id PK
    text code UK "98 suivi de 18 chiffres, généré par l’API"
    text email UK "normalisé"
    text first_name
    text last_name
    text billing_address "facultative, proposée à la facturation"
  }
  loyalty_card_aliases {
    text code PK "ancien code d’une carte fusionnée"
    uuid card_id FK
  }
  sales {
    uuid id PK
    uuid cashier_id FK
    uuid loyalty_id FK
    timestamptz created_at
    timestamptz paid_at
    timestamptz checkout_started_at "panier figé pendant l’encaissement"
    jsonb checkout_attempt "mode et montant de l’encaissement en cours"
    jsonb seller "identité du magasin figée au paiement"
  }
  sale_lines {
    uuid sale_id PK,FK
    text gencod PK,FK
    text name
    integer unit_price_cents "prix figé à l’ajout"
    integer vat_rate_bps
    integer quantity
  }
  payment_attempts {
    uuid id PK
    uuid sale_id FK
    text method
    integer amount_cents
    integer tendered_cents
    integer change_cents
    boolean accepted
    timestamptz processed_at
    timestamptz voided_at "annulation"
    text reference UK "PAY-…"
  }
  stock_movements {
    uuid sale_id PK "sortie de stock de la vente"
    jsonb lines "lignes sorties"
    timestamptz created_at
  }
  invoices {
    uuid sale_id PK,FK
    integer number UK
    text name
    text address
    timestamptz issued_at
  }
  deliveries {
    uuid id PK
    uuid sale_id FK
    text type "ticket ou invoice"
    text status "pending, sent, failed"
    integer generation
    integer attempts
    timestamptz dispatch_after
    text recipient_email "adresse affichée à la caisse lors de la demande"
  }
  closing_reports {
    date business_date PK "journée du magasin"
    integer sales_count
    integer total_cents
    jsonb vat_breakdown "TVA par taux"
    jsonb by_method "montant par mode"
    timestamptz sent_at
  }
  register_closings {
    uuid id PK
    uuid cashier_id "caissier qui clôture"
    timestamptz opened_at "début de la période"
    timestamptz closed_at "clôture"
    integer sales_count
    integer total_cents
    jsonb by_method "montant par mode"
    timestamptz sent_at
  }
```

`open_food_facts` est un référentiel indépendant : il n’a pas de clé étrangère vers `catalog`. Il contient l’export de masse et les fiches lues par l’API ; le catalogue ne contient que les articles retenus par le magasin.

## Index et contraintes

| Objet                                                                            | Requête servie ou règle garantie                                                               |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `sessions_account`                                                               | Révocation de toutes les sessions d’un compte désactivé.                                       |
| `sessions_expiry`                                                                | Purge des sessions expirées.                                                                   |
| `sales_recent (created_at DESC, id DESC)`                                        | Historique de toutes les ventes (administrateur), pagination par curseur.                      |
| `sales_cashier_recent (cashier_id, created_at DESC, id DESC)`                    | Historique d’un caissier, même pagination.                                                     |
| `sales_loyalty`                                                                  | `ON DELETE SET NULL` quand une carte de fidélité est supprimée.                                |
| `loyalty_cards_email_unique (lower(btrim(email)))`                               | Une seule carte de fidélité par adresse e-mail, même si deux caisses la créent ensemble.       |
| `loyalty_card_aliases.code` clé primaire, `ON DELETE CASCADE`                    | Un ancien code désigne une seule carte et disparaît avec elle.                                 |
| `sales_paid (paid_at)` (partiel `WHERE paid_at IS NOT NULL`)                     | Ventes payées d’une journée, lues par le rapport de clôture.                                   |
| `sales_cashier_paid (cashier_id, paid_at)` (partiel `WHERE paid_at IS NOT NULL`) | Ventes payées d’un caissier sur la période de sa caisse, lues par le rapport de caisse.        |
| `register_closings_cashier (cashier_id, closed_at DESC)`                         | Clôture précédente d’un caissier, début de la période suivante.                                |
| `one_accepted_payment` (unique partiel `WHERE accepted`)                         | Une vente ne peut avoir qu’un seul paiement accepté, même si deux requêtes arrivent ensemble.  |
| `attempts_sale (sale_id, processed_at)`                                          | Lecture du paiement d’une vente.                                                               |
| `deliveries_dispatch` (partiel `WHERE status = 'pending'`)                       | Le job runner sélectionne les envois prêts sans parcourir les envois terminés.                 |
| `UNIQUE (sale_id, type)` sur `deliveries`                                        | Un seul suivi par vente et par document : un double clic ne crée pas deux envois.              |
| `invoices.sale_id` clé primaire, `number` identité                               | Une facture par vente, numérotation continue gérée par PostgreSQL.                             |
| `catalog_open_food_facts_pricing`                                                | Seul un article importé peut être sans prix ni TVA.                                            |
| `catalog.image_url`                                                              | Seules les images HTTPS de `images.openfoodfacts.org` sont acceptées (500 caractères maximum). |
| `CHECK` sur les montants, quantités et GENCOD                                    | La base refuse les valeurs hors domaine même si l’API était contournée.                        |

Les pages de liste utilisent une clé unique comme curseur : le GENCOD pour `catalog` et `inventory`, le nom d’utilisateur pour `accounts`, le code pour `loyalty_cards` (`WHERE gencod > $1 ORDER BY gencod LIMIT 101`) : la 101ᵉ ligne indique seulement qu’une page suivante existe.

## Concurrence

| Situation                                         | Mécanisme                                                                                                                                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deux caisses vendent le dernier article           | L’encaissement verrouille les lignes de stock dans l’ordre des GENCOD (`FOR UPDATE`), vérifie la quantité puis décrémente dans la même transaction. L’ordre fixe évite les interblocages.         |
| Paiement rejoué après une coupure                 | La vente est verrouillée ; un paiement identique renvoie la vente déjà payée ou reprend l’encaissement en cours, un paiement d’un autre mode ou montant est refusé (`payment_attempt_conflict`).  |
| Panier modifié avant la reprise d’un encaissement | Le panier est figé dès le début de l’encaissement (`409 checkout_in_progress`) ; le service stock refuse une sortie rejouée avec d’autres lignes (`409 stock_exit_mismatch`).                     |
| Un admin enregistre un stock pendant une vente    | `configure` verrouille la ligne de stock et compare `expectedOnHand` au stock réel : `409 stock_changed` au lieu d’écraser la vente.                                                              |
| Deux gérants modifient la même fiche article      | La modification porte la fiche affichée (`expected`) ; l’`UPDATE` ne touche la ligne que si elle est restée identique, sinon `409 article_changed` et rien n’est enregistré.                      |
| Plusieurs job runners publient les envois         | `FOR UPDATE SKIP LOCKED` répartit les envois entre instances ; l’identifiant BullMQ `<id>-<génération>` déduplique les publications.                                                              |
| Modification du catalogue et cache Redis          | La révision `catalog_revision` est incrémentée dans la même transaction que l’article ; la clé de cache contient la révision.                                                                     |
| Deux cartes créées pour la même adresse           | L’index `loyalty_cards_email_unique` refuse la seconde : `409 loyalty_card_exists`. Un code généré déjà pris est retiré au hasard, trois essais au plus (`503 loyalty_code_unavailable` ensuite). |
| Carte supprimée pendant son association           | L’association lit la carte avec `FOR KEY SHARE` : la suppression attend la fin de la transaction, la vente ne peut pas référencer une carte disparue.                                             |
| Erreurs de sérialisation PostgreSQL               | L’API répond `503 retry_transaction` : le client peut rejouer la requête.                                                                                                                         |
