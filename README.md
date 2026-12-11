# Checkoff

Checkoff est une caisse de magasin. Le caissier retrouve un produit dans le catalogue ou saisit son GENCOD, constitue le panier, encaisse la vente et obtient un ticket ou une facture PDF. Une carte de fidélité permet d’envoyer le document par mail.

Le monorepo contient un front React, une API NestJS (la caisse, seule exposée), cinq microservices NestJS (`users`, `articles`, `stock`, `payment` et `receipt` pour le rendu PDF) et un job runner NestJS/BullMQ. Ils utilisent TypeScript strict et PNPM workspaces. PostgreSQL stocke les ventes et les comptes. Redis assure le cache, la limitation de connexion et les files BullMQ.

## Démarrer la démo

La démonstration nécessite Node.js 24, PNPM 12.15 et Docker Compose.

```sh
node scripts/setup.ts
docker compose up --build --wait
docker compose cp gateway:/data/caddy/pki/authorities/local/root.crt /tmp/checkoff-ca.crt
curl --cacert /tmp/checkoff-ca.crt https://localhost:8443/health
```

Le script crée un fichier `.env` avec des secrets aléatoires. Le premier démarrage initialise le catalogue et le stock de démonstration automatiquement. Le service users initialise aussi le compte `ADMIN_USERNAME`, avec le mot de passe `ADMIN_PASSWORD` indiqué dans le même fichier. Ces valeurs ne réinitialisent pas un compte existant.

- **Caisse React** à `https://localhost:8443` ou `https://127.0.0.1:8443`. Installer l’autorité Caddy copiée ci-dessus dans le magasin de confiance des postes de démonstration.
- **Swagger** à `https://localhost:8443/docs/` ou `https://127.0.0.1:8443/docs/` et spécification JSON à `/docs/openapi.json`. Se connecter via `POST /api/auth/login`, puis saisir le JWT dans **Authorize**.
- **Mailpit** à `http://127.0.0.1:8025` pour lire les messages de démonstration et leurs pièces jointes.

Le paiement carte est simulé par le service payment ; les espèces sont réglées par la caisse. Le service receipt envoie les mails : configurer `SMTP_URL`, `MAIL_FROM` et `SMTP_REQUIRE_TLS=1` pour utiliser un serveur SMTP qui exige STARTTLS, ou utiliser une URL `smtps://` pour TLS implicite. Pour une caisse accessible sur le réseau du magasin, renseigner `CHECKOFF_DOMAIN` et `CHECKOFF_BIND_ADDRESS`, et distribuer la CA Caddy aux postes. L’accès par adresse IP ne fonctionne qu’en local, sur `127.0.0.1` : les autres postes doivent passer par le nom indiqué dans `CHECKOFF_DOMAIN`.

Dans **Paramètres → Fiche magasin**, un administrateur peut modifier le nom, l’adresse, l’identifiant fiscal et le logo du ticket (PNG ou JPEG, 256 Kio maximum). `STORE_NAME`, `STORE_ADDRESS` et `STORE_TAX_ID` servent à initialiser cette fiche au premier démarrage. Le ticket PDF est prévu pour un rouleau de 80 mm et affiche l’heure du magasin selon `STORE_TIME_ZONE` (`Europe/Paris` par défaut). Chaque vente conserve l’identité et le logo du magasin au moment de l’encaissement, pour le téléchargement comme pour l’envoi par mail.

Dans la caisse, active **Caméra**, autorise son accès et place le code-barres dans le cadre. La caisse interroge `POST /api/articles/scan` pour retrouver le GENCOD dans le catalogue du magasin. Un bip confirme l’ajout au panier. Le prix et la TVA doivent être renseignés pour vendre l’article. Un GENCOD inconnu est refusé et doit être ajouté depuis **Base articles**.

Pour scanner un autre exemplaire du même article, retire le code-barres du cadre environ une seconde avant de le présenter à nouveau. Sur un autre appareil du réseau, le navigateur doit faire confiance au certificat HTTPS de la caisse pour accéder à sa caméra.

Une douchette USB (lecteur de codes-barres) se branche sans réglage : elle se présente comme un clavier, tape le code puis appuie sur Entrée. Si le champ **Saisie du code-barres** a le focus, le code y est tapé et validé comme à la main. Sinon, la caisse reconnaît une rafale d’au moins 8 caractères tapés à moins de 50 ms d’intervalle et terminée par Entrée, et ajoute l’article sans rien d’autre à faire ; une saisie au clavier, plus lente, n’est jamais prise pour un scan. Une douchette 2D qui lit un lien GS1 Digital Link est aussi acceptée. Pendant la pesée ou le paiement, la douchette est ignorée hors des champs, comme la caméra. La caméra reste disponible en secours. Dans **Base articles**, un scan hors d’un champ ouvre l’article s’il existe déjà, sinon lance la recherche Open Food Facts ; une fiche en cours de saisie n’est jamais remplacée.

### Rôles du magasin

Dans **Comptes**, le patron (le compte `ADMIN_USERNAME`) attribue à chaque compte l’un des huit rôles : patron, gérant, chef de caisse, caissier, chef de rayon, gestionnaire des stocks, accueil ou comptable. Chaque rôle ne voit que ses pages. Le gérant gère les comptes des employés. Voir [Rôles et permissions](docs/architecture.md#rôles-et-permissions).

### Vente au poids et balance trackpad

Dans **Base articles**, cocher **Vendu au poids** : le prix saisi est au kilo et le stock est en grammes. À la caisse, choisir ou scanner l’article ouvre le panneau **Pesée** à la place du pavé numérique. Sur un Mac à trackpad Force Touch, lancer la balance avec .NET 11 :

```sh
dotnet run -c Release --project tools/trackpad-scale
```

Poser un doigt légèrement sur le trackpad et appuyer sur Entrée, puis poser l’aliment en gardant le doigt et appuyer de nouveau sur Entrée : la caisse ajoute le poids de l’aliment seul. Sans la balance, saisir le poids en grammes (`742`) ou en kilos (`0,742`). Sur un poste qui n’est pas un Mac, la caisse ne propose que le poids en grammes. Voir [l’architecture](docs/architecture.md#balance-trackpad).

### Imprimante de tickets

Chaque poste de caisse peut avoir son imprimante thermique USB de 80 mm (ESC/POS), pilotée par un petit agent C# qui tourne sur le poste. L’agent n’écoute aucun port : il ouvre un flux sortant vers Checkoff et reçoit les tickets à imprimer. La conception est décrite dans [l’impression des tickets](docs/impression-tickets.md).

1. Un gestionnaire déclare l’imprimante dans **Paramètres > Imprimantes de tickets** et copie son jeton (`ckp_…`), affiché une seule fois.
2. Sur le poste, avec .NET 11 :

   ```sh
   PRINTER_TOKEN=ckp_… CHECKOFF_CA_FILE=caddy-root.crt dotnet run -c Release --project tools/receipt-printer
   ```

   Sans `PRINTER_TARGET`, c’est une **imprimante virtuelle** : chaque ticket est enregistré dans `tickets/` (`.bin` tel qu’envoyé à l’imprimante, aperçu `.txt`), pour travailler sans le matériel. Voir [tools/receipt-printer](tools/receipt-printer/README.md).

Après le paiement, la caisse **propose** le ticket (loi AGEC) : le bouton **Imprimer le ticket** l’envoie à l’imprimante de ce poste, choisie une fois et gardée dans le navigateur. Une réimpression sort marquée **DUPLICATA**. La caisse suit l’impression en temps réel ; si elle échoue, ou sans imprimante, le ticket PDF reste le dernier recours (téléchargement ou mail).

### Afficheur client sur téléphone

Le bouton **Afficheur client** de la caisse ouvre une pop-up avec un QR code. Le client le scanne avec l’appareil photo de son téléphone : la page `/afficheur` s’ouvre, sans connexion, et montre en direct les articles qui passent, le total, puis le remerciement et la monnaie rendue, comme l’afficheur client d’un supermarché. La pop-up indique quand le téléphone est relié ; **Dissocier les téléphones** coupe l’afficheur.

Le téléphone doit joindre l’adresse de la caisse : une caisse ouverte sur `localhost` ne marche pas, il faut l’ouvrir avec l’adresse du poste sur le réseau ou en ligne. Voir [l’architecture](docs/architecture.md#afficheur-client).

## Mise en ligne

Checkoff se met en ligne sur une VM gratuite (Oracle Cloud Always Free ou crédit DigitalOcean du GitHub Student Pack), avec le même `docker-compose.yml`. La pesée sur trackpad marche aussi en ligne : la caisse lit la balance sur le Mac de la personne connectée, lancée avec `SCALE_ORIGINS=https://<site de la caisse>`. Toutes les étapes sont dans [la mise en ligne](docs/mise-en-ligne.md).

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
NODE_EXTRA_CA_CERTS=/tmp/checkoff-ca.crt pnpm test:concurrency
```

`pnpm test:concurrency` charge la stack lancée : des dizaines d’encaissements simultanés sur les deux réplicas API, puis l’arrêt d’une réplique en pleine charge. Il relit ensuite PostgreSQL pour vérifier que stock, ventes et paiements restent cohérents (voir [l’architecture](docs/architecture.md)).

`pnpm test:services` démarre `docker-compose.test.yml` : PostgreSQL, Redis et Mailpit en mémoire, sur des ports dédiés. Les tests d’intégration démarrent les vraies applications Nest sur ces services, chacune avec sa propre base : chaque microservice seul, et l’API avec les vrais services users, articles, stock et payment. Le paquet `@checkoff/testing` regroupe la remise à zéro des bases et un faux service PDF ; `@checkoff/service/testing` démarre un microservice sur un port libre. `pnpm test:services:stop` arrête ces services.

Les rapports HTML se trouvent sous `apps/*/coverage`. Le code de démarrage des processus (`main.ts`) est exclu de la mesure par un commentaire `v8 ignore` : les modules qu’il démarre sont testés directement.

Les configurations ESLint partagées sont dans `packages/eslint` : `base.js` applique les jeux recommandés de typescript-eslint (strict et typé), sonarjs, unicorn et perfectionist, avec quelques règles stylistic compatibles avec Prettier. `nest.js` et `react.js` en héritent. Chaque exception est justifiée par un commentaire dans la configuration. Le test `smoke` exerce l’application via HTTPS avec une base de démonstration et Mailpit. Il contrôle le catalogue prérempli, Swagger, les autorisations, les deux réplicas API, l’encaissement concurrent, l’idempotence, les PDF et la livraison SMTP. La CI publie aussi un rapport de couverture du back-end mesuré pendant cette démonstration.

Les branches d’intégration sont `develop` et `main`. Ouvrir les PR de fonctionnalité vers `develop`, puis une PR de `develop` vers `main` pour le rendu. Utiliser des Conventional Commits et créer un commit de fusion GitHub pour la PR vers `main`.

Voir [la documentation](docs/README.md) : cahier des charges, architecture et démonstration, base de données, organisation et modèles de rapport.

## Catalogue Open Food Facts

Un administrateur ouvre **Base articles** (`/articles`) pour rechercher, modifier ou ajouter une fiche. Dans **Ajouter un article**, activer la caméra pour scanner un QR code contenant un GENCOD, un lien produit Open Food Facts ou un lien GS1 Digital Link. Il est aussi possible de scanner le code-barres ou de saisir le GENCOD. `GET /api/articles/:gencod/preview` réutilise une référence Open Food Facts de moins de 24 heures, ou interroge Open Food Facts pour la rafraîchir. En cas d’indisponibilité, il utilise la référence locale si elle existe. L’aperçu renseigne le formulaire, prix et TVA compris quand ils peuvent être proposés. Vérifier la fiche, compléter ce qui manque, puis cliquer sur **Enregistrer la fiche** pour ajouter l’article. Le mode **Saisie manuelle** permet de remplir une fiche sans rechercher auprès d’Open Food Facts : le prix et la TVA y sont saisis à la main.

Pour un article scanné, le prix proposé est la médiane des 10 derniers relevés en euros d’[Open Prices](https://prices.openfoodfacts.org), hors promotions et prix au kilo. La TVA est déduite des catégories Open Food Facts : 5,5 % pour l’alimentaire ; 20 % pour l’alcool, les confiseries, la margarine et le chocolat, sauf le chocolat noir ou au lait en tablette (5,5 %). Le message sous le formulaire indique le nombre de relevés et la catégorie retenue. Le résultat d’Open Prices est gardé 24 heures dans Redis. Sans relevé, sans catégorie ou si Open Prices ne répond pas, le champ reste vide et l’article s’ajoute quand même. `POST /api/articles/import` enregistre les mêmes propositions.

Quand la fiche Open Food Facts a une photo de face, l’aperçu l’affiche, que le GENCOD soit scanné à la caméra ou saisi. À l’enregistrement, l’API reprend l’adresse de la photo dans le référentiel `open_food_facts`, jamais celle envoyée par le navigateur, et n’accepte que les images HTTPS de `images.openfoodfacts.org`. La photo apparaît ensuite dans le catalogue de la caisse, sur l’article sélectionné et dans la base articles ; si elle ne charge pas, le pictogramme de la catégorie la remplace. Les photos d’Open Food Facts sont sous licence [CC BY-SA](https://creativecommons.org/licenses/by-sa/3.0/deed.fr), la source est indiquée sous la photo. La migration `004-product-photos` ajoute la colonne `catalog.image_url` et reprend la photo des articles déjà importés.

Les nouveaux articles démarrent avec un stock à zéro. La page **Stock** (`/stock`) affiche les quantités et permet de les corriger. `PUT /api/stock/:gencod` exige `expectedOnHand`, la quantité lue avant la correction. Si une vente ou une autre correction a changé cette quantité pendant la saisie, la correction est refusée et la quantité réelle est rechargée. Les opérations sont aussi disponibles dans Swagger.

La page **Cartes de fidélité** (`/fidelite`) permet à un administrateur de rechercher une carte par nom, e-mail ou code, de la créer, de la modifier, de la supprimer et de télécharger son PDF. À la caisse, scanner une carte l’associe à la vente. `POST /api/loyalty-cards` attend `{ email, firstName, lastName }` et renvoie le code généré.

Le référentiel PostgreSQL `open_food_facts` contient les fiches alimentaires de l’export de masse. Le catalogue de caisse contient les articles sélectionnés pour le magasin. La route d’import direct `POST /api/articles/import`, accessible aux administrateurs dans Swagger, enrichit le référentiel avec les champs disponibles et peut le consulter en cas d’indisponibilité d’Open Food Facts. Les données produit proviennent d’[Open Food Facts](https://world.openfoodfacts.org/data) sous [ODbL](https://opendatacommons.org/licenses/odbl/1-0/). Les prix et les stocks restent des données du magasin.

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
