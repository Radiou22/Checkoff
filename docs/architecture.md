# Architecture et démonstration

```mermaid
flowchart LR
  Poste["Caisse React"] -->|"HTTPS"| Gateway["Caddy"]
  Gateway -->|"forward_auth : jeton"| Users["users"]
  Gateway -->|"Round robin + acteur"| API["API caisse NestJS (2 réplicas)"]
  API -->|"Connexion, comptes"| Users
  API -->|"Fiches"| Articles["articles"]
  API -->|"Contrôle et sortie"| Stock["stock"]
  API -->|"Carte, annulation"| Payment["payment"]
  API -->|"Rendu PDF"| Receipt["receipt"]
  Articles -->|"Stock initial"| Stock
  Articles -->|"HTTPS"| OFF["Open Food Facts"]
  API & Users & Articles & Stock & Payment --> PG[("PostgreSQL principale")]
  API & Users & Articles & Stock --> Redis[("Redis")]
  Worker["Job runner receipt-email (2 réplicas)"] -->|"Outbox et suivi"| PG
  Worker -->|"BullMQ"| Redis
  Worker -->|"Envoi d'un justificatif"| Receipt
  Reports["Job runner closing-report (2 réplicas)"] -->|"Ventes du jour, rapport"| PG
  Reports -->|"Planification BullMQ"| Redis
  Reports -->|"Envoi du rapport"| Receipt
  API -->|"Demande de rapport"| Redis
  Worker & Stock & Users -->|"Pub/sub temps réel"| Redis
  Redis -->|"Évènements"| API
  API -->|"SSE via Caddy"| Poste
  Receipt -->|"SMTP"| Mail["Mailpit ou serveur SMTP"]
```

L’API est la seule application exposée par Caddy. Elle porte le panier, les totaux et la TVA, la coordination de l’encaissement, le règlement en espèces et Swagger.

L’authentification se fait à la passerelle. Pour chaque route `/api/*` sauf la connexion, Caddy fait vérifier le jeton Bearer par le service users (`forward_auth`). Un refus `401` est renvoyé tel quel au client. Sinon, Caddy transmet à l’API l’acteur (en-tête `x-checkoff-actor`) avec le secret interne. Caddy retire d’abord ces deux en-têtes de la requête du client, qui ne peut donc pas les forger. L’API n’accepte l’acteur qu’accompagné du secret, puis vérifie que le rôle de l’acteur a la permission demandée par la route (voir [Rôles et permissions](#rôles-et-permissions)). Elle appelle les microservices en HTTP sur le réseau Docker, avec l’en-tête `x-checkoff-internal` qui porte `INTERNAL_TOKEN`. Chaque microservice refuse un appel sans ce secret et n’expose sans jeton que `GET /health`. Les mails restent asynchrones : l’API inscrit la demande, le job runner la publie dans BullMQ et demande l’envoi au service receipt, qui rend le PDF et l’envoie par SMTP.

| Application       | Responsabilité                                                                                                                                                                                         | Tables possédées                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| `apps/front`      | Caisse React et client HTTP typé.                                                                                                                                                                      | —                                                                                                                           |
| `apps/api`        | Passerelle publique `/api/...` et Swagger, panier, totaux et TVA, encaissement coordonné, fidélité, factures, fiche magasin, demandes d’envoi, file d’impression des tickets.                          | `sales`, `sale_lines`, `loyalty_cards`, `invoices`, `deliveries`, `store_settings`, `store_logos`, `printers`, `print_jobs` |
| `apps/users`      | Comptes et rôles, mots de passe scrypt, sessions et JWT, vérification des jetons pour la passerelle, limitation des connexions, administrateur initial.                                                | `accounts`, `sessions`                                                                                                      |
| `apps/articles`   | Base articles (création, lecture, modification, suppression), cache Redis des fiches, import et aperçu Open Food Facts avec quota partagé, prix et TVA proposés.                                       | `catalog`, `catalog_revision`, `open_food_facts`                                                                            |
| `apps/stock`      | Quantités, corrections avec contrôle de la valeur affichée, contrôle de disponibilité et sortie idempotente des articles d’une vente.                                                                  | `inventory`, `stock_movements`                                                                                              |
| `apps/payment`    | Paiement par carte uniquement (prestataire simulé), référence de paiement, paiement rejouable par vente, annulation par vente.                                                                         | `payment_attempts`                                                                                                          |
| `apps/receipt`    | Rendu PDF des tickets et factures à partir d’un instantané de vente, et des cartes de fidélité ; ticket ESC/POS 80 mm pour l’imprimante thermique ; envoi par mail (SMTP) avec le PDF en pièce jointe. | —                                                                                                                           |
| `apps/job-runner` | Files BullMQ choisies par `JOB_QUEUES` : envois de justificatifs (outbox, reprises, suivi) et rapports de clôture (journée du magasin et caisses).                                                     | lit `deliveries` et les ventes, écrit `closing_reports` et `register_closings`                                              |

Toutes les applications partagent la base PostgreSQL principale ; chacune n’y lit et n’écrit que ses tables. Au démarrage, chaque service applique les migrations manquantes sous le même verrou consultatif : une seule instance les exécute, même quand tous les réplicas démarrent ensemble.

Les contrats Zod et les calculs en centimes sont dans `packages/contracts`. Les outils des tests d’intégration sont dans `packages/testing`. Les transactions PostgreSQL et les contrats de travail du runner sont dans `packages/infra`. Le socle commun des microservices (garde interne, client HTTP, enveloppe d’erreur, `/health`, migrations) est dans `packages/service`. Les configurations TypeScript strictes et ESLint flat sont partagées dans `packages/tsconfig` et `packages/eslint`.

## Rôles et permissions

Chaque compte a l’un des huit rôles du magasin. Le contrat partagé `rolePermissions` (`@checkoff/contracts`) donne à chaque rôle une liste de permissions. L’API, avec `@Requires(...)` sur les routes, et le front, pour les pages affichées, lisent la même table. Une route refusée répond `403 permission_required`.

| Permission        | Ouvre                                                               | Patron | Gérant | Chef de caisse | Caissier | Chef de rayon | Gestionnaire des stocks | Accueil | Comptable |
| ----------------- | ------------------------------------------------------------------- | :----: | :----: | :------------: | :------: | :-----------: | :---------------------: | :-----: | :-------: |
| `sales:sell`      | Caisse : vente, pesée, paiement, facture, clôture de sa caisse      |   ✅   |   ✅   |       ✅       |    ✅    |               |                         |         |           |
| `sales:read_all`  | Ventes de toutes les caisses, tickets et factures (page **Ventes**) |   ✅   |   ✅   |       ✅       |          |               |                         |   ✅    |    ✅     |
| `reports:read`    | Rapports de clôture (`/api/reports/closing`)                        |   ✅   |   ✅   |       ✅       |          |               |                         |         |    ✅     |
| `articles:write`  | Base articles : création, modification, import, suppression         |   ✅   |   ✅   |                |          |      ✅       |                         |         |           |
| `stock:write`     | Correction du stock                                                 |   ✅   |   ✅   |                |          |      ✅       |           ✅            |         |           |
| `loyalty:create`  | Création d’une carte de fidélité et de son PDF                      |   ✅   |   ✅   |       ✅       |    ✅    |               |                         |   ✅    |           |
| `loyalty:manage`  | Page **Cartes de fidélité** : recherche, modification, suppression  |   ✅   |   ✅   |       ✅       |          |               |                         |   ✅    |           |
| `accounts:manage` | Page **Comptes**                                                    |   ✅   |   ✅   |                |          |               |                         |         |           |
| `store:write`     | Fiche magasin (page **Paramètres**)                                 |   ✅   |        |                |          |               |                         |         |           |

- **Consultation.** Tout compte connecté lit le catalogue et le stock.
- **Ventes visibles.** Sans `sales:read_all`, un compte ne voit que ses propres ventes et le suivi de leurs envois.
- **Hiérarchie des comptes.** Le patron (`admin`) gère tous les comptes. Le gérant gère ceux des employés, mais pas ceux du patron ni des gérants : il ne peut ni les modifier ni attribuer ces deux rôles (`403 role_not_assignable`). Personne ne désactive son propre compte ni ne change son rôle. Le compte du patron principal (`built_in`) reste patron et actif, et au moins un patron actif reste toujours dans le magasin.
- **Front.** Chaque rôle ne voit que ses pages, et la première est son accueil : la caisse pour un vendeur, **Ventes** pour l’accueil et le comptable, **Base articles** pour le chef de rayon, **Stock** pour le gestionnaire des stocks. Un vendeur termine sa session en clôturant sa caisse ; les autres rôles ont un bouton **Se déconnecter**.

## Données et concurrence

- `catalog` et `inventory` ont pour clé le GENCOD. Le navigateur traite ce code comme une chaîne pour conserver ses zéros initiaux.
- `sales` appartient à un compte et peut référencer une carte de fidélité. Les index `sales_recent` et `sales_cashier_recent` servent aux deux accès à l’historique. `sale_lines` fige le prix TTC et le taux de TVA par article. Les totaux HT et TVA sont arrondis au centime par ligne.
- L’encaissement est coordonné par l’API, sur la vente verrouillée (`FOR NO KEY UPDATE`) :
  1. le service stock contrôle la disponibilité ;
  2. le règlement : en espèces, la caisse contrôle le montant et calcule la monnaie ; par carte, le service payment enregistre le paiement, une seule fois par vente ;
  3. le service stock sort les articles, une seule fois par vente grâce à `stock_movements`, en verrouillant les lignes dans l’ordre des GENCOD ;
  4. l’API recopie le paiement dans `sales.payment` et clôt la vente.

  Si le service stock confirme à l’étape 3 qu’il manque des articles (`409 insufficient_stock`, rien n’a été sorti), l’API annule le paiement carte accepté (compensation) et répond `409`. Si le résultat de la sortie est inconnu (coupure, délai dépassé, erreur du service), l’API garde le paiement et répond `503` : le stock a peut-être déjà été sorti. Rejouer la même requête reprend alors l’encaissement. Le contrôle de l’étape 1 laisse passer une vente dont la sortie est déjà enregistrée, le paiement et la sortie ne sont pas refaits, et la vente est close. Pour que ce rejeu porte sur les articles déjà payés et sortis, l’API fige le panier dès le début de l’encaissement (`sales.checkout_started_at`) : tant que la vente n’est pas payée, modifier ou retirer une ligne est refusé (`409 checkout_in_progress`). La demande de paiement (mode et montant présenté) est enregistrée au même moment (`sales.checkout_attempt`) : un rejeu avec un autre mode ou un autre montant est refusé (`409 payment_attempt_conflict`), pour qu’un débit carte déjà accepté ne reste pas actif pendant que la vente est close en espèces. Le panier et la demande ne sont libérés que sur un refus confirmé (panier vide, paiement refusé, stock insuffisant), quand rien n’a été sorti du stock. Sur un stock insuffisant, au premier essai comme au rejeu, l’API demande d’abord au service payment d’annuler le débit carte accepté pour cette vente : le débit a pu être accepté lors d’un essai dont la réponse s’est perdue. Si cette annulation échoue, l’API répond `503` et la vente reste figée jusqu’au prochain rejeu. La vente expose la demande en cours (`pendingPayment`) : la caisse grise alors le panier et propose « Reprendre l’encaissement » avec le mode et le montant d’origine. Le service stock garde aussi les lignes de chaque sortie dans `stock_movements` et refuse un rejeu dont les lignes diffèrent (`409 stock_exit_mismatch`). Un paiement carte porte une référence `PAY-…` attribuée par le service payment, imprimée sur le ticket et la facture ; un règlement en espèces n’en a pas. Un index unique partiel interdit un deuxième paiement accepté et non annulé sur la même vente. Un paiement carte refusé est historisé ; un paiement refusé laisse le panier ouvert.

- `invoices` associe un seul numéro de facture à une vente. `deliveries` associe un seul suivi à une vente et à un type de document. Sa clé étrangère de vente évite la duplication. Le retrait d’une carte supprime l’association avec les ventes et bloque les futurs envois.
- Une carte de fidélité appartient à un client (prénom, nom, adresse de facturation facultative) et à une seule adresse e-mail. À l’émission d’une facture, la caisse pré-remplit le nom et l’adresse de facturation à partir de la carte associée à la vente ; le caissier peut les corriger avant d’émettre. L’API génère son code : `98` suivi de 18 chiffres tirés au hasard. La caisse reconnaît ce format au scan, au lecteur comme à la caméra, et associe la carte à la vente au lieu de chercher un article. Le service receipt rend la carte en PDF (`GET /api/loyalty-cards/:code/document`) avec un code-barres Interleaved 2 of 5. Les administrateurs gèrent les cartes depuis la page **Cartes de fidélité** (`/fidelite`) ; la liste est paginée par code. Les anciens codes d’une carte fusionnée restent acceptés (voir [Base de données](base-de-donnees.md)).
- Une demande d’envoi enregistre l’adresse affichée à la caisse (`deliveries.recipient_email`), et le job runner envoie le justificatif à cette adresse. Si l’e-mail de la carte a changé depuis l’affichage, l’API refuse la demande (`409 recipient_changed`) et la caisse recharge la vente pour montrer la nouvelle adresse.
- Les comptes utilisent des mots de passe hachés avec scrypt et des JWT de huit heures. Pour chaque requête, la passerelle fait vérifier le jeton par le service users, qui contrôle la signature puis la session ; l’API applique ensuite le rôle. Pour ne pas interroger PostgreSQL à chaque requête, la session vérifiée est gardée 60 secondes dans Redis (`checkoff:session:<jti>`). Une déconnexion ou une désactivation supprime la session en base puis écrit à sa place un marqueur `revoked`, que le cache ne peut pas écraser (`SET NX`) : le jeton est refusé dès la requête suivante, sur tous les réplicas. Passé 60 secondes, la vérification relit PostgreSQL, qui reste la référence ; si Redis est indisponible, elle lit directement PostgreSQL. Les requêtes SQL utilisent des paramètres préparés.

Le schéma détaillé, les index et les mécanismes de concurrence sont décrits dans [Base de données](base-de-donnees.md). L’initialisation PostgreSQL est dans `infra/db/001-init.sql` et s’exécute lors de la création du volume. L’ancienne version SQLite a un schéma distinct. Les données SQLite éventuelles ne sont pas importées par cette initialisation.

## Redis et traitements asynchrones

| Clés                                   | Rôle                                                                                                                                                         |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `checkoff:login:<minute>:<ip-hash>`    | Compte de tentatives de connexion partagé entre toutes les instances, expirant après 65 secondes.                                                            |
| `checkoff:session:<jti>`               | Session vérifiée (acteur en JSON) pendant 60 secondes, ou marqueur `revoked` écrit à la déconnexion et à la désactivation du compte.                         |
| `checkoff:catalog:<revision>:<gencod>` | Cache de fiche article, expirant après cinq minutes. La modification du catalogue incrémente la révision dans la même transaction SQL que l’article.         |
| `checkoff:openfoodfacts:requests`      | Ensemble trié des lectures Open Food Facts de la dernière minute, partagé par les réplicas : au-delà de 15, l’import répond `429`. Expire après 61 secondes. |
| `checkoff:openprices:<gencod>`         | Prix proposé (médiane et nombre de relevés Open Prices) ou marqueur `none` sans relevé, pendant 24 heures. Une panne d’Open Prices n’est pas mise en cache.  |
| `checkoff:queue:receipt-email:*`       | Clés BullMQ de la file d’envoi des tickets et factures. Redis persiste ces données via AOF.                                                                  |
| `checkoff:queue:closing-report:*`      | Clés BullMQ de la file des rapports de clôture, dont le planificateur `daily-closing` (un seul, quel que soit le nombre d’instances).                        |
| `checkoff:events` (canal)              | Pub/sub : évènements temps réel publiés par le job runner (suivi des envois) et le service stock (quantités), relayés par l’API aux flux SSE.                |
| `checkoff:sessions:revoked` (canal)    | Pub/sub : sessions terminées, publiées par le service users ; chaque réplica de l’API ferme les flux SSE qu’elles avaient ouverts.                           |

| File             | Déposée par                                                                                                | Traitement                                                                                        | Pourquoi une file                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `receipt-email`  | Le job runner, depuis l’outbox `deliveries` alimentée par l’API                                            | Rendu du ticket ou de la facture et envoi SMTP par le service receipt                             | L’envoi dépend d’un serveur SMTP lent ou indisponible : la caisse répond tout de suite, avec reprises. |
| `closing-report` | Le planificateur BullMQ chaque soir (`CLOSING_REPORT_CRON`), un administrateur, ou la clôture d’une caisse | Calcul des ventes de la journée, enregistrement dans `closing_reports`, PDF envoyé à la direction | Calcul sur toutes les ventes du jour, déclenché à heure fixe sans dépendre d’une requête HTTP.         |

`POST /api/checkouts/:id/documents/:type/email` inscrit la tâche durable et retourne `202`. La même URL en `GET` expose l’état `pending`, `sent` ou `failed`. Les diffuseurs sélectionnent les demandes prêtes avec `FOR UPDATE SKIP LOCKED`. L’identifiant Redis combine l’identifiant SQL et le numéro de génération, ce qui déduplique les publications concurrentes. Après un échec définitif, un nouveau POST démarre une nouvelle génération.

Les workers vérifient la génération sous verrou, vérifient que la carte existe toujours, lisent l’adresse enregistrée avec la demande, demandent l’envoi au service receipt puis enregistrent le résultat. Un service receipt injoignable laisse l’envoi en attente d’une nouvelle tentative. BullMQ effectue jusqu’à quatre tentatives avec délai exponentiel. Le Message-ID reste stable pour les tentatives d’une même génération. Comme pour tout envoi SMTP, un arrêt entre l’acceptation du mail par le serveur et la confirmation en base peut produire une nouvelle livraison. Le justificatif PDF reste disponible.

Le rapport de clôture porte sur une journée du magasin, dans le fuseau `STORE_TIME_ZONE`. Chaque soir à 22 h (`CLOSING_REPORT_CRON`, `0 22 * * *` par défaut), le planificateur BullMQ dépose une tâche. Il est enregistré sous l’identifiant fixe `daily-closing` : les réplicas qui démarrent le mettent à jour sans le dupliquer, et une seule instance traite chaque tâche. Un administrateur peut aussi demander une journée avec `POST /api/reports/closing` (`202`). L’identifiant de tâche `closing-<date>` évite les doublons tant qu’une demande est en attente. Le job runner calcule les totaux HT, la TVA par taux et le montant par mode de paiement, enregistre le rapport, puis le service receipt envoie le PDF à `CLOSING_REPORT_TO`. Un nouveau calcul de la même journée remplace l’ancien. `GET /api/reports/closing` liste les rapports.

Chaque caisse a aussi son propre rapport. Le bouton « Clôturer la caisse » appelle `POST /api/registers/close` (`202`), ouvert aux caissiers comme aux administrateurs. La période de la caisse commence à la clôture précédente de l’utilisateur, ou au début de la journée du magasin s’il n’a pas encore clôturé ce jour-là, et se termine au moment de la clôture. L’API enregistre la clôture dans `register_closings` et dépose la tâche `register-<id>` dans la file `closing-report` au sein de la même transaction : si Redis refuse la tâche, la clôture est annulée (`503 queue_unavailable`) et la période reste ouverte. La session prend fin ensuite. Une clôture est refusée avec `409 checkout_pending` tant qu’un encaissement de l’utilisateur est en cours. Le job runner calcule les ventes payées par cet utilisateur sur la période, puis le service receipt envoie le PDF « Clôture de la caisse de … » à `CLOSING_REPORT_TO`. Le rapport de la journée de 22 h reste envoyé en plus.

`JOB_QUEUES` choisit les files traitées par une instance (`receipt-email,closing-report` par défaut). Compose lance deux groupes : `job-runner` pour `receipt-email` et `job-runner-reports` pour `closing-report`, deux réplicas chacun. Une instance qui ne traite pas les rapports n’a pas besoin de `CLOSING_REPORT_TO`. Par défaut, `WORKER_MODE=both` active la publication (outbox, planification) et le traitement. Les valeurs `dispatch` et `email` permettent d’affecter ces rôles à des instances différentes. `WORKER_CONCURRENCY` règle le nombre d’envois traités en parallèle par instance.

## Temps réel

`GET /api/events` ouvre un flux Server-Sent Events (`text/event-stream`), protégé comme les autres routes par le jeton Bearer vérifié à la passerelle. Le front le lit avec `fetch` plutôt qu’`EventSource`, pour garder le jeton dans l’en-tête `Authorization` et non dans l’URL. Un seul flux est ouvert par session et partagé par les écrans.

| Évènement  | Publié par                                                                                                  | Reçu par                                                          | Effet dans la caisse                                                                                    |
| ---------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `delivery` | Le job runner, après l’enregistrement de l’envoi, de l’échec ou d’une nouvelle tentative                    | Le caissier de la vente et les rôles qui voient toutes les ventes | Le ticket ou la facture passe à « envoyé » (ou affiche l’erreur) sans cliquer sur « Vérifier l’envoi ». |
| `stock`    | Le service stock, après une correction ou la sortie des articles d’une vente                                | Toutes les sessions                                               | La page Stock affiche la nouvelle quantité ; le formulaire ouvert repart de cette valeur.               |
| `print`    | L’API, à la demande d’impression, au téléchargement du ticket par l’agent, à son résultat ou à l’expiration | Le caissier de la vente et les rôles qui voient toutes les ventes | Le ticket passe à « imprimé », ou l’erreur s’affiche avec le ticket PDF en dernier recours.             |
| `display`  | L’API, quand un téléphone appairé ouvre ou ferme son flux                                                   | Le caissier de la caisse appairée                                 | La pop-up d’appairage affiche « Téléphone relié à la caisse ».                                          |

Les services publient sur le canal Redis `checkoff:events` après la validation de leur transaction, pour qu’aucun client ne voie un état annulé. Chaque réplica de l’API garde une connexion Redis abonnée et relaie chaque message, validé par le contrat Zod `publishedEvent`, aux flux ouverts chez lui : un client reçoit tous les évènements quel que soit le réplica qui l’a servi. Une publication qui échoue (Redis indisponible) n’annule ni l’envoi ni le mouvement de stock : l’état reste lisible par `GET`, et la caisse garde le bouton « Vérifier l’envoi ».

L’API envoie un commentaire toutes les 25 secondes (`EVENTS_HEARTBEAT_MS`) pour que les proxys gardent la connexion ouverte. Quand une session prend fin (déconnexion, clôture de caisse, compte désactivé), le service users publie son identifiant sur `checkoff:sessions:revoked` et l’API ferme ses flux. Le front se reconnecte après une coupure, avec un délai qui double jusqu’à 30 secondes ; un refus `401` le ramène à l’écran de connexion. À l’arrêt d’un réplica, l’API ferme ses flux avant le serveur HTTP, et les clients se reconnectent sur un autre réplica.

## Imprimante de tickets

Le détail est dans [l’impression des tickets](impression-tickets.md). En bref :

- **File durable.** `POST /api/checkouts/:id/print { printerId }` enregistre un travail dans `print_jobs`. La première impression d’une vente est l’originale (index unique partiel sur `kind = 'ticket'`), les suivantes des duplicatas. Un verrou consultatif par vente rend le double clic sans effet : le travail en attente est renvoyé.
- **Agent sortant.** L’agent du poste (`tools/receipt-printer`) ouvre `GET /api/print/events` avec le jeton de son imprimante. L’API envoie d’abord les travaux `pending` et `sent`, puis les nouveaux, relayés entre réplicas par le canal Redis `checkoff:print`. L’agent télécharge `GET /api/print/jobs/:id/content` (le travail passe à `sent`), imprime, puis répond `POST /api/print/jobs/:id/result`.
- **Jeton de poste.** Un jeton `ckp_…` est vérifié par le service users à la passerelle (empreinte SHA-256 dans `printers`, imprimante non révoquée). Il donne l’en-tête `X-Checkoff-Printer`, jamais un acteur, et seulement pour une adresse sous `/api/print/` (transmise par Caddy dans `X-Forwarded-Uri`) : il n’ouvre que les routes `/api/print/*`, et une session n’ouvre pas celles-ci. La révocation ferme aussitôt le flux de l’agent.
- **Pas de double silencieux.** Un ticket téléchargé une seconde fois (agent tombé avant sa réponse) est rendu avec la mention **DUPLICATA**. L’agent tient un journal local des travaux imprimés et confirme sans réimprimer ceux qu’il y trouve. Un ticket pas imprimé dix minutes après la demande passe à `failed`.

## Afficheur client

Le téléphone d’un client sert d’afficheur client pour une caisse.

- **Appairage.** `POST /api/displays` (permission `sales:sell`) crée un jeton `ckd_…` lié au caissier, valable 12 heures ; seule son empreinte SHA-256 est gardée (`customer_displays`). La caisse le met dans un QR code vers `/afficheur#ckd_…` : le jeton est dans le fragment, que le navigateur n’envoie jamais au serveur. Le téléphone le garde dans son stockage local et le retire de la barre d’adresse. `DELETE /api/displays` dissocie tous les téléphones de la caisse et ferme leurs flux.
- **Jeton limité.** Le service users reconnaît le jeton `ckd_…` à la passerelle et pose l’en-tête `X-Checkoff-Display`, jamais un acteur. Il ne l’accepte que pour `/api/display` (adresse transmise par Caddy dans `X-Forwarded-Uri`) : ni la caisse, ni le temps réel du caissier, ni le relais de la balance. Un compte désactivé coupe aussi ses afficheurs.
- **Flux.** `GET /api/display/events` (SSE) envoie la vue tout de suite, puis à chaque changement de la caisse : vente ouverte, ligne modifiée ou retirée, carte de fidélité, paiement. Les ventes publient le caissier sur le canal Redis `checkoff:display` ; le réplica qui tient le flux relit la vente et l’envoie. La vue ne contient que les articles, quantités, prix et total, et la monnaie rendue : ni client, ni référence de paiement.
- **Écran.** Après le paiement, le téléphone affiche le remerciement deux minutes, puis l’accueil du magasin jusqu’au premier article de la vente suivante. Il se reconnecte seul après une coupure ; un refus `401` (jeton expiré ou dissocié) l’invite à scanner un nouveau QR code.

## Balance trackpad

Un article vendu au poids ouvre le panneau **Pesée** à la caisse. Le poids vient de la balance trackpad (`tools/trackpad-scale`), un petit service C# (.NET 11, ASP.NET) lancé sur le Mac de la caisse, à côté de Docker. Il lit la pression du trackpad Force Touch par le framework privé `MultitouchSupport` de macOS, avec la disposition de données d’OpenMultitouchSupport (licence MIT), et la diffuse en grammes, comme le fait le projet TrackWeight.

- **Flux.** `GET /scale/events` est un flux Server-Sent Events : poids moyen sur les 20 dernières mesures, stabilité et présence d’un doigt, cinq fois par seconde. Le service n’écoute que sur `127.0.0.1:5899`.
- **Lecture directe.** Le navigateur de la caisse lit `http://127.0.0.1:5899/scale/events` sur son propre poste, sans passer par la passerelle : la pesée marche aussi quand Checkoff est servi en ligne, et c’est le trackpad de la personne connectée qui est lu. Le jeton de session n’est jamais envoyé à la balance. Elle n’accepte que les sites de caisse listés dans `SCALE_ORIGINS` (CORS, et `Access-Control-Allow-Private-Network` pour l’accès d’un site public à l’adresse locale) ; les autres reçoivent 403. Safari refuse qu’une page HTTPS lise `http://127.0.0.1` : pour une caisse ouverte en local (`localhost` ou `127.0.0.1`), le front se rabat alors sur `/scale/events`, que Caddy relaie vers le Mac hôte après vérification du jeton. En ligne, ce relais n’est jamais utilisé, car il lirait le trackpad du serveur.
- **Poste sans Mac.** À l’ouverture de la caisse, le front regarde si le poste est un Mac (agent utilisateur macOS sans écran tactile, ce qui exclut l’iPad). Sinon, il ne tente pas de lire la balance et ne propose que la saisie du poids en grammes.
- **Pesée en deux temps.** Le trackpad ne mesure rien sans un doigt posé. Le premier appui sur Entrée pèse le doigt seul, le second le doigt et l’aliment : la caisse retient la différence. Il n’y a ni tare ni étalonnage à gérer.
- **Sans balance.** Si le service n’est pas lancé, la caisse l’indique, retente toutes les 3 secondes et propose la saisie du poids à la main.

La balance trackpad est une démonstration : ce n’est pas un instrument de pesage homologué, sa précision n’est pas garantie et elle exige un Mac à trackpad Force Touch. Elle ne fait pas partie de la CI, qui n’a pas de trackpad : la vente au poids y est testée avec le poids saisi.

## Démo des réplicas et observabilité

Après le démarrage décrit dans le [README](../README.md), installer les dépendances et compiler les contrats pour exécuter le client de test local :

```sh
pnpm install --frozen-lockfile
pnpm --filter @checkoff/contracts build
docker compose ps
NODE_EXTRA_CA_CERTS=/tmp/checkoff-ca.crt pnpm smoke
docker compose logs job-runner
docker compose exec api node -e "fetch('http://127.0.0.1:8080/metrics').then(r=>r.text()).then(console.log)"
```

Caddy distribue les requêtes aux deux instances API. Le test relève `X-Checkoff-Instance`, tente deux ventes sur le dernier article, rejoue le paiement gagnant, demande deux fois l’envoi d’un ticket et confirme la présence d’un seul message dans Mailpit. Les deux workers partagent la même file. Le statut d’envoi indique l’instance qui a traité le travail.

`GET /health` de chaque service vérifie PostgreSQL et, s’il l’utilise, Redis. L’API expose sur le réseau Docker un endpoint Prometheus `/metrics` avec le total des ventes payées, les envois en attente et les échecs. Ces compteurs SQL sont communs à tous les réplicas. La CI lance le lint, le build, les tests front et back avec couverture, puis une démonstration Compose de bout en bout.

## Couverture d’intégration

La CI instrumente les services TypeScript exécutés par Docker avec la configuration `docker-compose.coverage.yml`. Chaque conteneur écrit ses données V8 dans un répertoire propre. Après le test HTTPS, le rapport c8 agrège les exécutions et utilise les sources TypeScript pour le rapport HTML et LCOV. Pour reproduire cette mesure, démarrer une instance de démonstration instrumentée.

```sh
export COMPOSE_FILE=docker-compose.yml:docker-compose.coverage.yml
docker compose up --build --wait
docker compose cp gateway:/data/caddy/pki/authorities/local/root.crt /tmp/checkoff-ca.crt
NODE_EXTRA_CA_CERTS=/tmp/checkoff-ca.crt pnpm smoke
docker compose stop api job-runner job-runner-reports receipt users articles stock payment
docker compose run --rm --no-deps api node scripts/coverage-backend.ts
mkdir -p coverage
docker compose cp --index 1 api:/app/coverage-v8/report coverage/backend-e2e
```

## Stratégie de tests

| Niveau               | Outil                                                     | Ce qui est vérifié                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unitaire             | Vitest                                                    | Calculs de TVA et de monnaie, décision de paiement, décodage des fiches Open Food Facts, TVA déduite des catégories et prix médian Open Prices.                                                                                                                                                                                                                                                |
| Composants front     | Vitest, Testing Library, jsdom                            | Composants purs (catalogue, panier, pavé numérique) et parcours de caisse avec un `fetch` simulé.                                                                                                                                                                                                                                                                                              |
| Intégration back-end | Vitest, PostgreSQL, Redis, Mailpit (`pnpm test:services`) | Chaque microservice est testé seul sur sa base ; l’API est testée avec les vrais services users, articles, stock et payment : authentification et rôles, limitation Redis, cache du catalogue, conflits de stock, paiements concurrents et compensation, factures, PDF, import Open Food Facts, envoi BullMQ jusqu’à Mailpit.                                                                  |
| Concurrence et panne | `pnpm test:concurrency` sur Docker Compose                | 60 caisses pour 20 articles, chaque encaissement envoyé deux fois en même temps sur les deux réplicas API ; puis une réplique API arrêtée (`docker kill`) pendant 40 encaissements, rejoués à l’identique. La base est relue après chaque phase : stock jamais négatif, stock final égal au stock de départ moins les articles payés, une seule sortie de stock et un seul paiement par vente. |
| Bout en bout         | `pnpm smoke` sur Docker Compose                           | Parcours HTTPS sur les deux réplicas API, course sur le dernier article, idempotence, PDF et SMTP. La CI mesure aussi la couverture du back-end pendant ce parcours.                                                                                                                                                                                                                           |

Seuls les appels sortants vers Open Food Facts et Open Prices, et le rendu PDF (dans les tests de l’API et du job runner) sont simulés ; le microservice `receipt` a ses propres tests sur le vrai rendu. Les `main.ts`, qui ne font que démarrer les processus, sont exclus de la mesure par un commentaire `v8 ignore`.
