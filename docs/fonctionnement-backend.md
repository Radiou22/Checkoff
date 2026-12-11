# Comment fonctionne le backend de Checkoff

Checkoff est une application de caisse. Le backend connaît les articles du magasin, tient le stock, enregistre les encaissements et produit les tickets et factures. Ce guide suit une vente depuis le code-barres jusqu’au PDF, puis jusqu’à son envoi par mail.

## 1. Architecture générale

```mermaid
flowchart LR
    Browser["Navigateur de la caisse"] -->|"HTTPS"| Gateway["Caddy"]
    Gateway -->|"Interface et fichiers statiques"| Front["Front React"]
    Gateway -->|"/api, /health, /docs"| API["API NestJS · 2 réplicas"]
    API -->|"Catalogue, stock, ventes, sessions"| PG[("PostgreSQL")]
    API -->|"Cache et limites de requêtes"| Redis[("Redis")]
    API -->|"Fiche produit par GENCOD"| OFF["Open Food Facts"]
    API -->|"Génération d'un PDF à télécharger"| Receipt["Service PDF · NestJS et PDFKit"]
    Workers["Workers · 2 réplicas"] -->|"Demandes d'envoi et état"| PG
    Workers <-->|"File BullMQ"| Redis
    Workers -->|"Génération d'un PDF à joindre"| Receipt
    Workers -->|"SMTP"| Mail["Mailpit en local ou relais SMTP"]
```

Le navigateur parle à Caddy, par défaut sur `https://localhost:8443`. Caddy sert le front et répartit les requêtes vers les deux réplicas de l’API. Les sessions, le panier et le stock sont partagés en base. Une caisse peut appeler un réplica puis l’autre au cours de la même vente.

| Composant         | Responsabilité                                                                      | Emplacement                                               |
| ----------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------- |
| API               | Connexion, droits, catalogue, stock, fiche magasin, ventes et demandes de documents | [apps/api](../apps/api)                                   |
| Service PDF       | Construit un ticket thermique ou une facture à partir des données reçues            | [apps/receipt](../apps/receipt)                           |
| Workers           | Publient les demandes d’envoi dans BullMQ et traitent les jobs                      | [apps/job-runner](../apps/job-runner)                     |
| PostgreSQL        | Conserve les données métier, les transactions et les demandes d’envoi               | [Initialisation SQL](../infra/db/001-init.sql)            |
| Redis             | Héberge le cache du catalogue, les limites de requêtes et la file de travail        | [Infrastructure partagée](../packages/infra/src/index.ts) |
| Contrats partagés | Définissent les structures et validations utilisées par les applications            | [packages/contracts](../packages/contracts)               |

Le service PDF communique sur le réseau interne de Docker. En local, Mailpit reçoit les messages des workers et les affiche sur [localhost:8025](http://127.0.0.1:8025). [Configuration Docker Compose](../docker-compose.yml) · [Routage Caddy](../Caddyfile)

## 2. Anatomie d’une requête et droits d’accès

Prenons `PUT /api/stock/3017620422003`. Caddy transmet la requête à un réplica. Le garde NestJS vérifie le jeton et le rôle. La validation Zod vérifie le code et les quantités. Le contrôleur appelle le service de stock, qui effectue la mise à jour dans PostgreSQL. Une erreur métier remonte sous la forme JSON `{ "error": { "code": "...", "message": "..." } }`. [Démarrage de l’API](../apps/api/src/main.ts) · [Contrôleurs](../apps/api/src/controllers.ts)

```mermaid
flowchart TB
    Request["Requête HTTPS"] --> Caddy["Caddy"]
    Caddy --> Guard["Garde NestJS"]
    Guard -->|"Jeton et rôle acceptés"| Validation["Validation Zod"]
    Validation -->|"Données valides"| Controller["Contrôleur"]
    Controller --> Service["Service métier"]
    Service --> DB[("PostgreSQL")]
    Service --> Response["Réponse JSON ou PDF"]
    Guard -->|"Accès refusé"| Error["Erreur HTTP et code métier"]
    Validation -->|"Données invalides"| Error
    Service -->|"Règle métier violée"| Error
```

- `POST /api/auth/login` vérifie le mot de passe avec scrypt, crée une session en base et renvoie un JWT valable huit heures. Redis limite les tentatives de connexion par IP.
- Pour chaque requête protégée, le backend vérifie la signature du JWT puis consulte la session et le compte dans PostgreSQL. La déconnexion supprime la session. La désactivation d’un compte révoque ses sessions.
- Le caissier accède à ses ventes et peut encaisser. L’administrateur accède à toutes les ventes et gère notamment les articles, le stock, la fiche magasin et les comptes.

[Authentification, sessions et contrôle des rôles](../apps/api/src/auth.ts)

| Besoin                                       | Routes principales                                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentification et gestion des comptes      | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `/api/users`                                                            |
| Lire ou chercher un article                  | `GET /api/articles`, `GET /api/articles/:gencod`, `POST /api/articles/scan`                                                                  |
| Préremplir, créer ou modifier une fiche      | `GET /api/articles/:gencod/preview`, `POST /api/articles`, `PATCH /api/articles/:gencod`                                                     |
| Consulter ou ajuster le stock                | `GET /api/stock`, `GET /api/stock/:gencod`, `PUT /api/stock/:gencod`                                                                         |
| Configurer le magasin                        | `GET /api/store`, `PUT /api/store`                                                                                                           |
| Créer une vente, gérer le panier, encaisser  | `POST /api/checkouts`, `PUT /api/checkouts/:id/lines/:gencod`, `DELETE /api/checkouts/:id/lines/:gencod`, `POST /api/checkouts/:id/finalize` |
| Associer une carte de fidélité               | `PUT /api/checkouts/:id/loyalty-card`. Les cartes sont gérées sous `/api/loyalty-cards`.                                                     |
| Facturer, télécharger ou envoyer un document | `PUT /api/checkouts/:id/invoice`, `GET /api/checkouts/:id/documents/:type`, `POST` et `GET /api/checkouts/:id/documents/:type/email`         |

Les listes d’articles, de stock et de ventes utilisent un curseur. Le front transmet `nextAfter` comme paramètre `after` pour poursuivre. Swagger expose le détail des contrats sous `/docs/` et le schéma sous `/docs/openapi.json`. [Routes et documentation de l’API](../apps/api/src/controllers.ts)

## 3. Ce que PostgreSQL conserve

```mermaid
erDiagram
    ACCOUNTS ||--o{ SESSIONS : ouvre
    ACCOUNTS ||--o{ SALES : encaisse
    LOYALTY_CARDS o|--o{ SALES : rattache
    CATALOG ||--o| INVENTORY : "a pour stock"
    CATALOG ||--o{ SALE_LINES : "est vendu sur"
    SALES ||--o{ SALE_LINES : contient
    SALES ||--o{ PAYMENT_ATTEMPTS : enregistre
    SALES ||--o| INVOICES : facture
    SALES ||--o{ DELIVERIES : "demande un envoi"
    STORE_LOGOS o|--o| STORE_SETTINGS : illustre
```

| Données                                   | Règle importante                                                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `catalog` et `inventory`                  | Le GENCOD identifie l’article. Le catalogue contient notamment le nom, le prix et la TVA. Le stock contient la quantité disponible. Une création de fiche initialise un stock à zéro.                                          |
| `sales` et `sale_lines`                   | Une vente appartient à un caissier. Ses lignes conservent une copie des données de l’article, dont son libellé, son prix et sa TVA. La vente conserve l’identité du magasin dans `seller` au moment du paiement.               |
| `payment_attempts` et `invoices`          | Une vente peut enregistrer plusieurs tentatives de paiement. Un index unique partiel autorise un seul paiement accepté par vente. Une facture au plus est rattachée à chaque vente.                                            |
| `deliveries`                              | Une ligne par couple vente et type de document conserve la demande, le statut, le nombre de tentatives et la dernière erreur.                                                                                                  |
| `store_settings` et `store_logos`         | Une fiche magasin référence le logo courant. Un ticket historique retrouve son logo grâce au `logoId` enregistré dans le JSON `sales.seller`. Le diagramme représente les clés étrangères, ce qui exclut cette référence JSON. |
| `open_food_facts`                         | Conserve les fiches externes par GENCOD et la date de récupération. Peut contenir un produit qui n’existe pas dans le catalogue du magasin.                                                                                    |
| `catalog_revision` et `schema_migrations` | Suivent respectivement la version du cache catalogue et les migrations déjà exécutées.                                                                                                                                         |

PostgreSQL initialise le schéma et les articles de démonstration au premier démarrage d’un volume neuf. Au démarrage, l’API applique les migrations suivantes sous un verrou partagé afin que les deux réplicas ne les exécutent pas simultanément. Les variables `STORE_NAME`, `STORE_ADDRESS` et `STORE_TAX_ID` initialisent une fiche magasin absente. Les modifications ultérieures passent par `/api/store`.

[Schéma SQL](../infra/db/001-init.sql) · [Référentiel Open Food Facts](../infra/db/002-openfoodfacts.sql) · [Évolution de la fiche magasin](../infra/db/003-store-settings.sql) · [Migrations API](../apps/api/src/migrations.ts)

## 4. Du scan au catalogue et au stock

La caméra et ZXing tournent dans le navigateur. Le front envoie au backend le GENCOD déjà décodé. Le GENCOD est une chaîne numérique de 8 à 14 caractères, ce qui préserve les zéros initiaux. Pour un UPC-A de 12 chiffres, le backend connaît aussi sa variante EAN-13 avec un zéro initial. Il privilégie la correspondance exacte.

```mermaid
flowchart TB
    Camera["Code décodé par le navigateur"] --> Context{"Page de départ"}
    Context -->|"Caisse"| Scan["POST /api/articles/scan"]
    Scan --> Catalogue{"Article dans le catalogue ?"}
    Catalogue -->|"Oui"| Line["Le front envoie le PUT de la ligne du panier"]
    Catalogue -->|"Non"| Unknown["404 · article inconnu"]
    Context -->|"Base articles"| Preview["GET /api/articles/:gencod/preview"]
    Preview --> Cache{"Fiche locale récente ?"}
    Cache -->|"Oui"| Form["Préremplir le formulaire"]
    Cache -->|"Non"| OFF["Appeler Open Food Facts"]
    OFF -->|"Fiche trouvée"| Reference["Mettre à jour le référentiel local"]
    Reference --> Form
    OFF -->|"Erreur avec fiche locale disponible"| Form
    OFF -->|"Erreur sans fiche locale"| Manual["La saisie manuelle reste disponible"]
    Form -->|"Enregistrer la fiche"| Create["POST /api/articles"]
    Manual -->|"Enregistrer la fiche"| Create
    Create --> Rows[("Article et stock initial à 0")]
```

**En caisse.** Le scan cherche exclusivement dans le catalogue local. Si l’article existe, c’est le front qui adresse ensuite la requête d’ajout ou de mise à jour de la ligne du panier. Le service de vente exige un prix et une TVA renseignés pour accepter cette ligne. [Scanner côté front](../apps/front/src/camera-scanner.tsx) · [Catalogue](../apps/api/src/catalog.ts) · [Ventes](../apps/api/src/sales.ts)

**Dans la base articles.** L’aperçu renvoie une fiche locale récente si elle date de moins de 24 heures. Sinon, l’API peut contacter Open Food Facts avec un délai maximal de 6,5 secondes et une limite partagée de 15 appels sur 60 secondes. En cas d’erreur et si une ancienne fiche est disponible, elle sert de secours. L’aperçu peut écrire dans le référentiel externe local. La création de l’article magasin et de sa ligne de stock intervient quand l’administrateur enregistre le formulaire. L’API expose aussi une route distincte `POST /api/articles/import` pour un import direct. [Service Open Food Facts](../apps/api/src/open-food-facts.ts) · [Formulaire d’administration](../apps/front/src/admin-products.tsx)

**Consultation du catalogue.** La lecture par GENCOD utilise un cache Redis de cinq minutes, dont la clé inclut la révision du catalogue. Une écriture incrémente cette révision dans la même transaction, donc les lectures suivantes changent d’espace de clés. Si le cache est indisponible, la lecture revient à PostgreSQL. [Service catalogue](../apps/api/src/catalog.ts)

**Ajustement du stock.** Pour passer de 7 à 10 unités, le front envoie `expectedOnHand: 7` et `onHand: 10`. PostgreSQL effectue l’ajustement seulement si la quantité vaut encore 7 au moment de l’écriture. Si une vente concurrente l’a abaissée à 6, la requête renvoie `409 stock_changed` et l’administrateur peut revoir son ajustement avec la quantité à jour. [Service stock](../apps/api/src/catalog.ts)

## 5. Encaissement et concurrence

`POST /api/checkouts` ouvre une vente. Le front ajoute ensuite les lignes en donnant leur quantité totale. La première insertion d’une ligne prend le prix et la TVA en vigueur. Une modification ultérieure de quantité garde ces valeurs. Au paiement, le backend vérifie le stock disponible. Entre l’ajout au panier et le paiement, les articles restent disponibles pour les autres caisses.

```mermaid
sequenceDiagram
    participant F as Front de caisse
    participant A as API
    participant D as PostgreSQL
    F->>A: POST /api/checkouts
    A->>D: Créer une vente ouverte
    F->>A: PUT /api/checkouts/:id/lines/:gencod
    A->>D: Enregistrer la quantité et les données de l’article
    F->>A: POST /api/checkouts/:id/finalize
    A->>D: Ouvrir la transaction et verrouiller la vente
    A->>D: Verrouiller le stock des articles par ordre de GENCOD
    alt Stock insuffisant
        A->>D: Annuler la transaction
        A-->>F: 409
    else Montant refusé
        A->>D: Enregistrer le refus et valider la transaction
        A-->>F: 422 avec vente encore ouverte
    else Paiement accepté
        A->>D: Enregistrer le paiement et décrémenter le stock
        A->>D: Figer la fiche magasin et marquer la vente payée
        A->>D: Valider la transaction
        A-->>F: 200 avec la vente payée
    end
```

La carte est simulée et demande le montant exact. En espèces, l’API vérifie que le montant couvre le total et calcule le rendu de monnaie. Pour une vente déjà payée, répéter le même mode de paiement et le même montant renvoie la vente existante. Une demande différente renvoie un conflit. Le verrou sur la vente sérialise les appels concurrents et l’index unique protège l’enregistrement du paiement accepté.

Si deux caisses tentent de vendre le dernier exemplaire d’un article, la première à verrouiller son stock peut l’encaisser. L’autre attend, puis vérifie la quantité mise à jour. Le tri des GENCOD donne à toutes les transactions le même ordre de verrouillage lorsqu’elles touchent plusieurs articles. [Finalisation de vente](../apps/api/src/sales.ts) · [Contraintes SQL](../infra/db/001-init.sql)

### Calcul des montants

Les prix sont stockés en centimes et les taux de TVA en points de base, par exemple `550` pour 5,5 %. Le calcul part du TTC de la ligne, obtenu en multipliant le prix unitaire par la quantité. Le HT est arrondi au centime sur chaque ligne et la TVA est la différence entre TTC et HT. Le backend additionne ensuite les lignes et regroupe la TVA par taux.

| Exemple   | Quantité | Prix unitaire TTC |  Taux |  TTC ligne |   HT ligne |  TVA ligne |
| --------- | -------: | ----------------: | ----: | ---------: | ---------: | ---------: |
| Article A |        2 |            2,40 € | 5,5 % |     4,80 € |     4,55 € |     0,25 € |
| Article B |        1 |            1,60 € |  20 % |     1,60 € |     1,33 € |     0,27 € |
| **Total** |    **3** |                   |       | **6,40 €** | **5,88 €** | **0,52 €** |

[Calcul et lecture des ventes dans l’infrastructure partagée](../packages/infra/src/index.ts)

## 6. Ticket PDF, facture et logo

```mermaid
sequenceDiagram
    participant F as Front de caisse
    participant A as API
    participant D as PostgreSQL
    participant P as Service PDF
    F->>A: GET /api/checkouts/:id/documents/ticket
    A->>D: Lire la vente payée et ses lignes
    opt La vente a enregistré un logoId
        A->>D: Lire le PNG détenu par store_logos
    end
    A->>P: POST /internal/receipt<br/>En-tête x-checkoff-internal
    P->>P: Mettre en page le PDF avec PDFKit
    P-->>A: PDF généré
    A-->>F: PDF à télécharger
```

Le PDF est généré à la demande à partir de la vente payée. Le ticket est prévu pour un rouleau de 80 mm et affiche l’heure du magasin selon `STORE_TIME_ZONE`, qui vaut `Europe/Paris` par défaut. La facture est au format A4 et nécessite une facture préalablement enregistrée pour la vente via `PUT /api/checkouts/:id/invoice`. L’appel interne de génération a un délai maximal de cinq secondes. [Lecture des documents](../packages/infra/src/index.ts) · [Service PDF](../apps/receipt/src/receipt.ts) · [Mise en page thermique](../apps/receipt/src/ticket.ts)

Dans **Paramètres → Fiche magasin**, un administrateur peut enregistrer le nom, l’adresse, l’identifiant fiscal et le logo. L’API accepte un PNG ou un JPEG de 256 Kio au plus, le normalise en PNG gris dans un cadre maximal de 384 × 160 pixels et le stocke par empreinte SHA-256. Au paiement, l’API enregistre le nom, l’adresse, l’identifiant fiscal et le `logoId` utilisés pour cette vente. Quand la fiche change, les ventes déjà payées continuent à utiliser leur instantané d’origine.

Pour vérifier l’application d’un nouveau logo, enregistre la fiche, recharge-la pour vérifier que le logo a été conservé, puis encaisse une nouvelle vente et télécharge son ticket. Un ticket antérieur au changement s’appuie sur la fiche du magasin au moment de son paiement. [Fiche magasin et traitement du logo](../apps/api/src/store.ts) · [Test d’intégration de la fiche magasin](../apps/api/src/store.integration.test.ts)

## 7. Envoi de ticket ou de facture par mail

L’envoi nécessite une vente payée et une carte de fidélité associée. Pour une facture, celle-ci doit exister. `POST /api/checkouts/:id/documents/:type/email` enregistre une demande dans `deliveries` et répond `202`. Le front peut suivre son statut via `GET` sur la même URL.

```mermaid
sequenceDiagram
    participant F as Front
    participant A as API
    participant D as PostgreSQL
    participant X as Publication
    participant Q as BullMQ et Redis
    F->>A: POST /documents/:type/email
    A->>D: Écrire dans deliveries
    A-->>F: 202 avec le statut
    X->>D: Lire les demandes dues<br/>avec SKIP LOCKED
    X->>Q: Publier le job
    F->>A: GET /documents/:type/email
    A->>D: Lire le statut
    A-->>F: Statut, tentatives et erreur
```

PostgreSQL sert de boîte d’envoi durable. Le worker de publication interroge la base toutes les 500 ms par défaut, prend jusqu’à 20 demandes par lot et ignore les lignes déjà verrouillées par un autre worker. L’identifiant BullMQ dérive de l’identifiant de la demande et de sa génération. Une demande encore en attente peut être republiée, notamment après une interruption côté Redis. Un nouvel appel de l’API conserve la demande en attente ou déjà envoyée. Après un échec final, il démarre une nouvelle génération.

```mermaid
sequenceDiagram
    participant Q as BullMQ et Redis
    participant W as Consommateur
    participant D as PostgreSQL
    participant P as Service PDF
    participant M as SMTP
    Q->>W: Remettre le job
    W->>D: Verrouiller la demande<br/>et lire le destinataire
    W->>P: Générer le PDF
    W->>M: Envoyer le PDF en pièce jointe
    M-->>W: Destinataire accepté
    W->>D: Enregistrer sent
```

Le consommateur ignore un job obsolète ou une demande déjà terminée. Le diagramme précédent suit un envoi accepté par SMTP. En cas d’échec, la demande suit les transitions ci-dessous.

```mermaid
stateDiagram-v2
    [*] --> pending: demande enregistrée
    pending --> pending: échec temporaire, nouvelle tentative
    pending --> sent: SMTP accepte le destinataire
    pending --> failed: échec final ou destinataire absent
    failed --> pending: nouvelle demande, génération suivante
```

Un échec temporaire peut entraîner jusqu’à quatre tentatives au total, avec un délai exponentiel de 2 secondes pour la première reprise. Le destinataire est relu depuis la carte de fidélité au traitement. Si le processus s’arrête après l’acceptation du mail par SMTP et avant l’enregistrement de `sent`, une reprise peut envoyer un doublon. Le même `Message-ID` est utilisé lors des tentatives d’une même génération. [Enregistrement des demandes](../apps/api/src/sales.ts) · [Publication et traitement des jobs](../apps/job-runner/src/jobs.ts) · [Configuration BullMQ](../packages/infra/src/index.ts)

## 8. Exploiter et diagnostiquer le backend

| Symptôme ou signal                            | Vérification                                                                                                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Le front démarre mais les requêtes échouent   | Vérifier les conteneurs et appeler `GET /health` via Caddy. Ce point de contrôle vérifie PostgreSQL et Redis.                                                                   |
| `401` ou `403`                                | Vérifier la connexion, la validité de la session et le rôle. Pour une vente, vérifier aussi à quel caissier elle est rattachée.                                                 |
| `404` au scan                                 | Vérifier le GENCOD dans la base articles. Une fiche Open Food Facts seule ne rend pas le produit disponible en caisse.                                                          |
| `409` sur le stock ou au paiement             | Lire le code d’erreur et actualiser la vente et le stock. Cela peut signaler une quantité modifiée, un stock insuffisant ou une finalisation contradictoire.                    |
| `422` au paiement                             | Vérifier le montant reçu et le mode de paiement. En cas de refus du paiement, la tentative est enregistrée et la vente reste ouverte.                                           |
| `429` à la connexion ou à la prévisualisation | Une limite de requêtes est atteinte. Vérifier le code d’erreur et le flux concerné avant de réessayer.                                                                          |
| `503 retry_transaction`                       | L’API a rencontré un conflit SQL transitoire, par exemple un verrou indisponible. Reprendre l’opération à partir de son état courant.                                           |
| Mail en attente ou en échec                   | Examiner le statut et `lastError` retournés par l’API, ainsi que les logs de `job-runner`, le destinataire et la connexion SMTP.                                                |
| Compteurs d’activité                          | `/metrics` expose les nombres de ventes payées et d’envois en attente ou en échec, calculés sur la base partagée. Il est accessible directement sur le service API dans Docker. |

Commandes locales depuis la racine du dépôt.

```bash
docker compose up --build --wait
docker compose ps
docker compose logs --tail=100 api job-runner receipt
```

`pnpm test:services` démarre les services dédiés aux tests. `pnpm test` lance les suites du dépôt, dont les tests d’intégration API, génération PDF et envoi. `pnpm smoke` exerce le système Docker via HTTPS, notamment la répartition des requêtes. Il réalise des écritures de démonstration dans la base ciblée. Le README détaille la configuration du certificat local.

[Lancement du projet](../README.md) · [Architecture existante](architecture.md) · [Détail des index et du schéma](base-de-donnees.md) · [Pipeline CI](../.github/workflows/ci.yml)
