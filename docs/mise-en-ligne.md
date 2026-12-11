# Mise en ligne

Checkoff tourne en ligne avec le même `docker-compose.yml` qu’en local : passerelle Caddy, API, microservices, PostgreSQL et Redis sur une seule machine. La base est créée et pré-remplie au premier lancement (`infra/db/001-init.sql`), puis les migrations s’appliquent au démarrage des services. Aucun service managé n’est nécessaire.

## Hébergement retenu

Grégory David n’a pas mis son VPS à disposition du projet. L’équipe passe donc par une offre gratuite ou par un tunnel, au choix :

| Solution                                                              | Coût                                             | En ligne                           | Quand l’utiliser                     |
| --------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------- | ------------------------------------ |
| VM **Oracle Cloud Always Free** (Ampere A1, jusqu’à 4 cœurs et 24 Go) | gratuit, carte bancaire demandée à l’inscription | en permanence                      | adresse stable pour le correcteur    |
| VPS payé avec le crédit **DigitalOcean** du GitHub Student Pack       | gratuit tant que le crédit dure                  | en permanence                      | si l’inscription Oracle échoue       |
| **Cloudflare Tunnel** depuis le Mac d’un membre                       | gratuit, sans compte pour un tunnel rapide       | tant que le Mac et Docker tournent | démonstration ponctuelle, soutenance |

La stack lance une vingtaine de conteneurs (deux réplicas par service Node) : prévoir au moins 4 Go de mémoire et 2 cœurs. Les images sont construites sur la machine ; le déploiement sur processeur ARM (Oracle Ampere) n’a pas encore été essayé.

## Sur une VM (Oracle Cloud ou VPS)

1. Ouvrir les ports **443** (et 80, facultatif) dans le pare-feu de l’hébergeur. Sur Oracle Cloud, il faut aussi les ouvrir dans la « security list » du réseau virtuel et dans le pare-feu du système.
2. Faire pointer un nom de domaine vers l’adresse IP de la VM (enregistrement A). Sans domaine, `<ip>.sslip.io` résout vers l’IP et suffit pour Let’s Encrypt.
3. Installer Docker, cloner le dépôt et créer `.env` depuis `.env.example`, avec en plus :

   ```dotenv
   CHECKOFF_DOMAIN=caisse.exemple.fr
   # Adresse e-mail du compte Let's Encrypt : Caddy obtient et renouvelle le certificat seul.
   CHECKOFF_TLS=equipe@exemple.fr
   CHECKOFF_BIND_ADDRESS=0.0.0.0
   CHECKOFF_HTTPS_PORT=443
   ```

4. Lancer `docker compose up -d --build --wait`. La caisse est servie sur `https://caisse.exemple.fr`.

Mailpit reste lié à `127.0.0.1` sur la VM : les e-mails de démonstration se lisent par un tunnel SSH (`ssh -L 8025:127.0.0.1:8025 vm`).

## Par Cloudflare Tunnel

Sur le Mac qui fait tourner la stack (`docker compose up -d --build --wait`) :

```bash
cloudflared tunnel --url https://localhost:8443 --no-tls-verify --http-host-header localhost --origin-server-name localhost
```

`cloudflared` affiche une adresse publique `https://….trycloudflare.com`, en HTTPS, qui change à chaque lancement. Caddy garde son certificat local : seul le tunnel le voit.

## Balance trackpad en ligne

La page de caisse ne passe pas par le serveur pour peser : elle lit la balance directement sur le poste qui l’affiche, à l’adresse `http://127.0.0.1:5899`. La pesée marche donc avec Checkoff en ligne.

- **Le poste est un Mac** : la caisse lit le trackpad du Mac de la personne connectée. Il faut lancer la balance sur ce Mac en autorisant le site en ligne :

  ```bash
  SCALE_ORIGINS=https://caisse.exemple.fr dotnet run -c Release --project tools/trackpad-scale
  ```

  `SCALE_ORIGINS` liste les sites de caisse autorisés à lire le poids, séparés par des virgules ; par défaut, seulement les adresses locales. Un autre site est refusé (403). Chrome peut demander d’autoriser le site à « accéder aux appareils du réseau local » : accepter.

- **Le poste n’est pas un Mac** (Windows, Linux, tablette, iPad) : il n’a pas de trackpad à lire. La caisse le détecte à l’ouverture et ne propose que la saisie du poids en grammes.

Cette lecture a été vérifiée depuis une page servie par un autre site en HTTP. Depuis une page HTTPS, les navigateurs actuels considèrent `127.0.0.1` comme sûr et l’autorisent, mais Safari reste à essayer.

## Déploiement continu

Le workflow de déploiement automatique (connexion SSH à la VM à chaque fusion sur `main`, puis `docker compose up -d --build --wait`) sera ajouté une fois l’hébergement choisi : il a besoin de l’adresse de la VM et d’une clé SSH dans les secrets GitHub.
