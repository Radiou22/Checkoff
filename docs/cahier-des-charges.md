# Cahier des charges

## Contexte

Checkoff est une caisse de magasin accessible depuis un navigateur. Elle doit permettre d’encaisser sur plusieurs postes en même temps, garder un stock juste et envoyer les justificatifs par mail aux clients qui ont une carte de fidélité.

Le projet est réalisé dans le cadre de la majeure WebService (Expert Développement Web, Ynov). Les contraintes techniques de cette majeure sont rappelées dans [Exigences non fonctionnelles](#exigences-non-fonctionnelles).

## Utilisateurs

| Profil             | Besoins                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Patron             | Tous les droits : comptes de tous les rôles, fiche magasin, catalogue, stock, cartes de fidélité, ventes et rapports de toutes les caisses.                                               |
| Gérant             | Les droits du patron, sauf la fiche magasin. Il gère les comptes des employés, mais pas ceux du patron ni des gérants.                                                                    |
| Chef de caisse     | Vendre, voir les ventes et les rapports de clôture de toutes les caisses, gérer les cartes de fidélité.                                                                                   |
| Caissier           | Retrouver un article par GENCOD ou dans le catalogue, constituer le panier, encaisser, éditer le ticket ou la facture, associer une carte de fidélité. Il ne voit que ses propres ventes. |
| Chef de rayon      | Tenir la base articles (prix, TVA, vente au poids, import Open Food Facts) et corriger le stock.                                                                                          |
| Gestionnaire stock | Corriger le stock des articles.                                                                                                                                                           |
| Accueil            | Gérer les cartes de fidélité et retrouver le ticket ou la facture d’une vente.                                                                                                            |
| Comptable          | Consulter les ventes, tickets, factures et rapports de clôture, sans rien modifier.                                                                                                       |
| Client             | Recevoir son ticket ou sa facture par mail grâce à sa carte de fidélité. Il n’a pas de compte dans l’application.                                                                         |
| Développeur tiers  | Construire un autre client (application mobile, borne) à partir de la documentation Swagger.                                                                                              |

## Périmètre

### Epics et user stories

Les priorités suivent la méthode MoSCoW : **M** (indispensable), **S** (important), **C** (souhaitable).

#### E1 — Authentification et rôles

| ID    | En tant que    | Je veux                                                                                   | Afin de                           | Priorité |
| ----- | -------------- | ----------------------------------------------------------------------------------------- | --------------------------------- | -------- |
| US1.1 | caissier       | me connecter avec un identifiant et un mot de passe                                       | accéder à la caisse               | M        |
| US1.2 | administrateur | créer des comptes caissier et les désactiver                                              | contrôler qui peut encaisser      | M        |
| US1.3 | administrateur | qu’une désactivation ou une déconnexion coupe l’accès immédiatement sur tous les serveurs | ne pas laisser de session ouverte | M        |
| US1.4 | gérant         | que les essais de mot de passe soient limités                                             | résister au forçage des comptes   | S        |
| US1.5 | patron         | donner à chaque compte un rôle du magasin (gérant, chef de caisse, comptable…)            | limiter chacun à son métier       | S        |

#### E2 — Catalogue et stock

| ID    | En tant que    | Je veux                                                                            | Afin de                          | Priorité |
| ----- | -------------- | ---------------------------------------------------------------------------------- | -------------------------------- | -------- |
| US2.1 | caissier       | rechercher un article par nom, marque ou GENCOD                                    | le retrouver vite                | M        |
| US2.2 | administrateur | créer et modifier un article (prix TTC, taux de TVA)                               | tenir le catalogue à jour        | M        |
| US2.3 | administrateur | corriger le stock d’un article                                                     | refléter l’inventaire réel       | M        |
| US2.4 | administrateur | importer un produit depuis Open Food Facts par son GENCOD                          | éviter la saisie de la fiche     | S        |
| US2.5 | administrateur | que mon enregistrement du stock soit refusé si une vente l’a modifié entre-temps   | ne jamais écraser une vente      | S        |
| US2.6 | administrateur | voir le stock changer en direct quand une caisse vend ou qu’un autre poste corrige | travailler sur la bonne quantité | C        |
| US2.7 | administrateur | vendre un article au poids, avec un prix au kilo et un stock en grammes            | vendre les fruits et légumes     | S        |

#### E3 — Encaissement

| ID    | En tant que    | Je veux                                                                             | Afin de                               | Priorité |
| ----- | -------------- | ----------------------------------------------------------------------------------- | ------------------------------------- | -------- |
| US3.1 | caissier       | ajouter, modifier et retirer des lignes du panier                                   | constituer la vente                   | M        |
| US3.2 | caissier       | encaisser en espèces avec calcul de la monnaie, ou par carte (simulée)              | clôturer la vente                     | M        |
| US3.3 | gérant         | que deux caisses ne puissent pas vendre le même dernier article                     | garder un stock juste                 | M        |
| US3.4 | caissier       | pouvoir renvoyer le même paiement après une coupure réseau sans encaisser deux fois | ne pas facturer deux fois le client   | M        |
| US3.5 | administrateur | consulter l’historique des ventes                                                   | suivre l’activité                     | S        |
| US3.6 | caissier       | clôturer ma caisse et que la direction reçoive son rapport par mail                 | rendre compte des ventes de ma caisse | S        |
| US3.7 | caissier       | peser un article vendu au poids sur le trackpad du Mac, ou saisir son poids         | encaisser les fruits et légumes       | C        |

#### E4 — Justificatifs et fidélité

| ID    | En tant que    | Je veux                                                                                                   | Afin de                                                | Priorité |
| ----- | -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | -------- |
| US4.1 | caissier       | télécharger le ticket de caisse en PDF                                                                    | le remettre au client                                  | M        |
| US4.2 | caissier       | émettre une facture numérotée avec nom et adresse du client                                               | répondre aux clients professionnels                    | S        |
| US4.3 | caissier       | créer une carte de fidélité (prénom, nom, e-mail) et l’associer à la vente, ou scanner la carte du client | identifier le client                                   | S        |
| US4.4 | client         | recevoir mon ticket ou ma facture par mail                                                                | ne pas garder de papier                                | S        |
| US4.5 | caissier       | suivre en direct l’état de l’envoi (en attente, envoyé, échoué)                                           | prévenir le client en cas d’échec                      | C        |
| US4.6 | administrateur | rechercher, créer, modifier et supprimer les cartes de fidélité                                           | tenir le fichier clients à jour                        | S        |
| US4.7 | caissier       | télécharger la carte de fidélité en PDF, avec son code-barres                                             | la remettre au client pour qu’il la présente en caisse | C        |

### Hors périmètre

- Paiement réel par carte bancaire : le paiement carte est simulé.
- Gestion multi-magasins, promotions, retours et avoirs.
- Comptes clients et espace client en ligne.
- Interface soignée : la majeure ne valorise pas l’UX/UI, l’effort porte sur la qualité du code et des web services.

## Critères d’acceptation transverses

- Les montants sont calculés en centimes entiers. Le HT et la TVA sont arrondis par ligne, puis ventilés par taux.
- Toute erreur de l’API suit l’enveloppe `{ "error": { "code", "message" } }`, avec un code stable que les clients peuvent tester.
- Une vente payée n’est plus modifiable. Une facture est unique par vente.
- Un envoi par mail est demandé une seule fois par vente et par type de document, même si l’utilisateur clique plusieurs fois.
- Une facture ne peut être envoyée qu’après avoir été émise.
- Une adresse e-mail ne porte qu’une carte de fidélité, et une vente qu’une carte. Le code de la carte est généré par l’application.
- Un justificatif part à l’adresse affichée à la caisse : si l’e-mail du client a changé entre-temps, l’envoi est refusé et la caisse affiche la nouvelle adresse.

## Exigences non fonctionnelles

| Exigence de la majeure                                             | Réponse de Checkoff                                                                                                      | Détails                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| API NestJS, job runner, au moins un microservice, front React      | `apps/api`, `apps/job-runner`, `apps/users`, `apps/articles`, `apps/stock`, `apps/payment`, `apps/receipt`, `apps/front` | [Architecture](architecture.md)                    |
| Monorepo PNPM, `apps/`, `packages/`, `docs/`                       | Workspaces PNPM, paquets `@checkoff/*`                                                                                   | [README](../README.md)                             |
| TypeScript strict, `noImplicitAny`, pas de `any`                   | `packages/tsconfig`, règle `no-explicit-any`                                                                             | `packages/tsconfig/node.json`                      |
| ESLint flat config partagée, Prettier                              | `packages/eslint` : `base.js`, `nest.js`, `react.js`                                                                     | [README](../README.md)                             |
| Scalabilité, plusieurs réplicas sans conflit                       | 2 API et 2 workers derrière Caddy, JWT, sessions vérifiées en base, verrous SQL, `SKIP LOCKED`                           | [Architecture](architecture.md)                    |
| Base optimisée, index cohérents                                    | PostgreSQL, index des accès réels                                                                                        | [Base de données](base-de-donnees.md)              |
| API documentée par Swagger                                         | `/docs/` et `/docs/openapi.json`                                                                                         | [README](../README.md)                             |
| Jobs BullMQ configurables par variables d’environnement            | `JOB_QUEUES`, `WORKER_MODE`, `WORKER_CONCURRENCY`                                                                        | [Architecture](architecture.md)                    |
| Redis : données partagées, jobs, cache                             | Limitation de connexion, quota Open Food Facts, cache du catalogue, files BullMQ, pub/sub temps réel                     | [Architecture](architecture.md)                    |
| Sécurité : rôles, SQLi, XSS                                        | Guard global, requêtes paramétrées, validation Zod, Helmet, aucun HTML injecté côté React                                | [Architecture](architecture.md)                    |
| Couverture de tests front et back                                  | Vitest, tests d’intégration sur PostgreSQL, Redis et Mailpit                                                             | [Architecture](architecture.md#stratégie-de-tests) |
| Docker Compose avec base préremplie                                | `docker-compose.yml`, `infra/db/001-init.sql`                                                                            | [README](../README.md)                             |
| Git : `main` et `develop`, Conventional Commits, merge sans squash | Vérifié en CI sur les PR                                                                                                 | [Organisation](organisation.md)                    |
