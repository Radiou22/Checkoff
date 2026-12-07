# Checkoff

Checkoff est une caisse de magasin. Le caissier retrouve un produit dans le catalogue ou saisit son GENCOD, constitue le panier, encaisse la vente et obtient un ticket ou une facture PDF. Une carte de fidélité permet d’envoyer le document par mail.

Le monorepo contient un front React, une API NestJS, un microservice NestJS de rendu PDF et un job runner NestJS/BullMQ. Ils utilisent TypeScript strict et PNPM workspaces. PostgreSQL stocke les ventes et les comptes. Redis assure le cache, la limitation de connexion et les files BullMQ.

## Démarrer la démo

La démonstration nécessite Node.js 24, PNPM 12.15 et Docker Compose.

```sh
node scripts/setup.ts
docker compose up --build --wait
docker compose cp gateway:/data/caddy/pki/authorities/local/root.crt /tmp/checkoff-ca.crt
curl --cacert /tmp/checkoff-ca.crt https://localhost:8443/health
```

Le script crée un fichier `.env` avec des secrets aléatoires. Le premier démarrage initialise le catalogue et le stock de démonstration automatiquement. L’API initialise aussi le compte `ADMIN_USERNAME`, avec le mot de passe `ADMIN_PASSWORD` indiqué dans le même fichier. Ces valeurs ne réinitialisent pas un compte existant.

- **Caisse React** à `https://localhost:8443`. Installer l’autorité Caddy copiée ci-dessus dans le magasin de confiance des postes de démonstration.
- **Swagger** à `https://localhost:8443/docs/` et spécification JSON à `/docs/openapi.json`. Se connecter via `POST /api/auth/login`, puis saisir le JWT dans **Authorize**.
- **Mailpit** à `http://127.0.0.1:8025` pour lire les messages de démonstration et leurs pièces jointes.

Le paiement carte est simulé. Configurer `SMTP_URL`, `MAIL_FROM` et `SMTP_REQUIRE_TLS=1` pour utiliser un serveur SMTP qui exige STARTTLS, ou utiliser une URL `smtps://` pour TLS implicite. `STORE_NAME`, `STORE_ADDRESS` et `STORE_TAX_ID` configurent l’identification du magasin sur les PDF. Pour une caisse accessible sur le réseau du magasin, renseigner `CHECKOFF_DOMAIN` et `CHECKOFF_BIND_ADDRESS`, et distribuer la CA Caddy aux postes.

## Développer et vérifier

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test:services
pnpm coverage
NODE_EXTRA_CA_CERTS=/tmp/checkoff-ca.crt pnpm smoke
```

`pnpm test:services` démarre `docker-compose.test.yml` : PostgreSQL, Redis et Mailpit en mémoire, sur des ports dédiés. Les tests d’intégration de l’API, du job runner et du microservice receipt démarrent les vraies applications Nest sur ces services, chacun avec sa propre base. Le paquet `@checkoff/testing` regroupe la remise à zéro des bases et un faux service PDF. `pnpm test:services:stop` arrête ces services.

Les rapports HTML se trouvent sous `apps/*/coverage`. Le code de démarrage des processus (`main.ts`) est exclu de la mesure par un commentaire `v8 ignore` : les modules qu’il démarre sont testés directement.

Les configurations ESLint partagées sont dans `packages/eslint` : `base.js` applique les jeux recommandés de typescript-eslint (strict et typé), sonarjs, unicorn et perfectionist, avec quelques règles stylistic compatibles avec Prettier. `nest.js` et `react.js` en héritent. Chaque exception est justifiée par un commentaire dans la configuration. Le test `smoke` exerce l’application via HTTPS avec une base de démonstration et Mailpit. Il contrôle le catalogue prérempli, Swagger, les autorisations, les deux réplicas API, l’encaissement concurrent, l’idempotence, les PDF et la livraison SMTP. La CI publie aussi un rapport de couverture du back-end mesuré pendant cette démonstration.

Les branches d’intégration sont `develop` et `main`. Ouvrir les PR de fonctionnalité vers `develop`, puis une PR de `develop` vers `main` pour le rendu. Utiliser des Conventional Commits et créer un commit de fusion GitHub pour la PR vers `main`.

Voir [la documentation](docs/README.md) : cahier des charges, architecture et démonstration, base de données, organisation et modèles de rapport.

## Catalogue Open Food Facts

Dans la caisse, un administrateur ouvre **Ajouter un produit**, saisit le GENCOD et lance l’import. La fiche est récupérée côté serveur puis ajoutée au catalogue avec un stock initial de zéro. Pour la vendre, renseigner le prix TTC, le taux de TVA et le stock. Réimporter un GENCOD existant conserve les données commerciales du magasin. Les mêmes actions sont disponibles dans Swagger.

Le référentiel PostgreSQL `open_food_facts` contient les fiches alimentaires de l’export de masse. Le catalogue de caisse contient les articles sélectionnés pour le magasin. L’import unitaire enrichit une fiche avec les champs disponibles via l’API et utilise le référentiel local en cas d’indisponibilité. Les données produit proviennent d’[Open Food Facts](https://world.openfoodfacts.org/data) sous [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Les prix et les stocks restent des données du magasin.

Pour recharger le référentiel, utiliser DuckDB 2 et Docker Compose. La projection lit les colonnes nécessaires de l’export officiel et conserve les fiches alimentaires actives avec un nom et un GENCOD de 8 à 14 chiffres.

```sh
duckdb <<'SQL'
INSTALL httpfs;
LOAD httpfs;
SET VARIABLE source = 'https://huggingface.co/datasets/openfoodfacts/product-database/resolve/main/food.parquet';
.read scripts/project-open-food-facts.sql
COPY checkoff_off_catalog TO '/tmp/checkoff-off.csv' (FORMAT csv, HEADER true);
SQL
bash scripts/load-open-food-facts.sh /tmp/checkoff-off.csv
```

L’import de masse peut être relancé. Les fiches déjà présentes, notamment celles enrichies par l’API, sont conservées. L’identifiant HTTP de Checkoff peut être personnalisé dans `OPEN_FOOD_FACTS_USER_AGENT`. Un quota Redis partagé entre les réplicas limite les lectures à 15 requêtes par minute.
