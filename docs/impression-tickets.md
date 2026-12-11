# Impression des tickets sur imprimante thermique

Proposition d’architecture, pas encore mise en œuvre. Objectif : imprimer le ticket de caisse sur une vraie imprimante thermique 80 mm (ESC/POS) branchée au PC de caisse, alors que les services de Checkoff tournent sur un serveur distant.

## Principe retenu

Un **agent d’impression** tourne sur le PC de caisse, comme la [balance trackpad](architecture.md#balance-trackpad). Il est relié à l’imprimante (USB ou réseau local) et ouvre un flux Server-Sent Events **vers le serveur**. Quand un ticket doit être imprimé, le serveur le signale sur ce flux ; l’agent télécharge le ticket déjà converti en ESC/POS, l’envoie à l’imprimante, puis confirme le résultat.

```mermaid
sequenceDiagram
  participant Front as Caisse (navigateur)
  participant API as API
  participant Receipt as Service receipt
  participant Agent as Agent d’impression (PC de caisse)
  participant Printer as Imprimante ESC/POS

  Agent->>API: GET /api/print/events (jeton du poste)
  API-->>Agent: travaux en attente, puis nouveaux travaux
  Front->>API: POST /api/checkouts/:id/print
  API->>API: insère le travail dans print_jobs
  API-->>Agent: event: job (id du travail)
  Agent->>API: GET /api/print/jobs/:id/content
  API->>Receipt: rendu ESC/POS (instantané de vente, profil imprimante)
  Receipt-->>API: octets ESC/POS
  API-->>Agent: octets ESC/POS
  Agent->>Printer: octets bruts (USB ou TCP 9100)
  Agent->>API: POST /api/print/jobs/:id/result (printed ou failed)
  API-->>Front: SSE /api/events : état de l’impression
```

## Avis sur cette architecture

Elle est adaptée au projet, pour trois raisons.

- **La connexion part du PC de caisse.** Le serveur n’a jamais besoin de joindre le réseau du magasin : pas de port à ouvrir, pas d’adresse fixe, et ça marche derrière n’importe quelle box. C’est ce qui rend l’architecture compatible avec une mise en ligne sur une VM.
- **L’impression ne dépend pas de l’onglet de caisse.** Le serveur décide qu’un ticket est à imprimer, après validation de la vente. Un onglet fermé ou rechargé ne fait pas perdre de ticket, contrairement à une impression lancée par le navigateur.
- **Le projet sait déjà le faire.** Le SSE de `GET /api/events` (lecture par `fetch`, heartbeat de 25 s, relais Redis entre réplicas) et le modèle d’outbox des envois (`deliveries`) se réutilisent presque tels quels.

Différence avec la balance : la balance est **lue par le navigateur** sur `127.0.0.1:5899`, parce que la page a besoin du poids en direct. L’imprimante est **pilotée par le serveur** via l’agent, parce que c’est la vente validée côté serveur qui déclenche l’impression. Les deux sens sont justifiés.

Points à traiter pour que ce soit fiable, détaillés plus bas :

1. Le SSE ne garantit pas la livraison : un message envoyé pendant une coupure est perdu. Il faut une **file durable** en base, le SSE ne servant qu’à réveiller l’agent.
2. Le SSE va dans un seul sens : l’agent confirme par une **requête HTTP séparée**.
3. L’agent n’est pas une personne connectée : il lui faut une **identité de poste**, distincte des sessions.
4. Un **double ticket** reste possible si l’agent plante entre l’impression et la confirmation : il faut le limiter et le rendre visible.

## Composants

| Composant                         | Rôle                                                                                                                                                                                               |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools/receipt-printer` (nouveau) | Agent .NET sur le PC de caisse, comme `tools/trackpad-scale`. Ouvre le flux, télécharge les travaux, écrit sur l’imprimante, confirme. Se reconnecte seul.                                         |
| `apps/api`                        | Table `print_jobs`, routes d’impression, flux SSE des imprimantes, relais de l’état d’impression vers la caisse.                                                                                   |
| `apps/receipt`                    | Nouveau rendu ESC/POS du ticket, à côté du rendu PDF. Le PDF reste utilisé pour l’email.                                                                                                           |
| `apps/users`                      | Vérifie aussi le jeton d’un poste d’impression à la passerelle et pose un en-tête `X-Checkoff-Printer` à la place de l’acteur : pas de nouveau rôle, seules les routes `/api/print/*` l’acceptent. |
| `apps/front`                      | Bouton « Imprimer le ticket » (et « Réimprimer »), choix de l’imprimante du poste, affichage de l’état (en attente, imprimé, échec, imprimante hors ligne).                                        |

L’agent ne parle qu’à l’API publique, à travers Caddy. Le service receipt reste interne : c’est l’API qui lui demande le rendu, comme pour les emails.

## Données

Deux nouvelles tables, appartenant à l’API.

**`printers`** : une ligne par imprimante déclarée par un administrateur.

| Colonne                    | Contenu                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`, `name`               | Identifiant et nom affiché (« Caisse 1 »).                                                             |
| `token_hash`               | Empreinte du jeton du poste. Le jeton n’est affiché qu’une fois, à la création ; il peut être révoqué. |
| `paper_width`, `code_page` | Profil de rendu : 80 ou 58 mm, table de caractères (PC858 pour `€` et les accents).                    |
| `cash_drawer`              | Présence d’un tiroir-caisse branché sur l’imprimante.                                                  |
| `last_seen_at`, `status`   | Dernier signe de vie de l’agent et dernier état remonté (prête, plus de papier, capot ouvert).         |

**`print_jobs`** : la file durable, sur le modèle de `deliveries`.

| Colonne                        | Contenu                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------- |
| `id`, `sale_id`, `printer_id`  | Travail, vente imprimée, imprimante cible.                                      |
| `kind`                         | `ticket` ou `duplicate` (réimpression, imprimée avec la mention « DUPLICATA »). |
| `open_drawer`                  | Ouvrir le tiroir après impression (paiement en espèces).                        |
| `state`                        | `pending`, `sent`, `printed`, `failed`.                                         |
| `sent_at`, `attempts`, `error` | Suivi des envois à l’agent et dernier échec.                                    |

Un index unique partiel sur (`sale_id`) où `kind = 'ticket'` interdit deux impressions originales de la même vente : un rejeu de requête ne produit pas deux tickets.

## Protocole entre le serveur et l’agent

**Flux** : `GET /api/print/events`, avec `Authorization: Bearer <jeton du poste>`.

- À l’ouverture, le serveur envoie d’abord tous les travaux `pending` ou `sent` de cette imprimante, puis les nouveaux au fil de l’eau. L’agent n’a donc pas besoin de `Last-Event-ID` : une reconnexion rattrape tout ce qui a été manqué.
- Chaque évènement ne porte que l’identifiant : `event: job` / `data: {"id":"…"}`. Les octets ne passent pas par le flux, qui reste léger et en texte.
- Le heartbeat existant (25 s) sert aussi à détecter une coupure : sans rien reçu pendant 60 s, l’agent ferme et rouvre le flux.
- Entre réplicas, la création d’un travail est publiée sur Redis (`checkoff:events` ou un canal dédié), comme les autres évènements temps réel. Le réplica qui tient le flux de l’imprimante le relaie.

**Contenu** : `GET /api/print/jobs/:id/content` renvoie les octets ESC/POS (`application/octet-stream`) et passe le travail à `sent`. Le rendu est refait à chaque demande à partir de l’instantané de la vente : il n’y a rien à stocker, et un travail peut être retéléchargé.

**Résultat** : `POST /api/print/jobs/:id/result` avec `printed` ou `failed` et un message. L’API passe le travail à l’état final et publie l’évènement vers la caisse.

**État de l’imprimante** : l’agent lit l’état de l’imprimante (commande ESC/POS `DLE EOT`) et le remonte par `POST /api/print/status` quand il change. La caisse peut alors afficher « Plus de papier » avant même d’imprimer.

## Pannes et doubles impressions

| Situation                                           | Comportement                                                                                                                                                                |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agent arrêté ou PC éteint                           | Le travail reste `pending`. Il est imprimé à la reconnexion. La caisse affiche « Imprimante hors ligne » d’après `last_seen_at`.                                            |
| Coupure réseau pendant l’envoi de l’évènement       | Évènement perdu, travail toujours `pending` : renvoyé à la reconnexion.                                                                                                     |
| Imprimante sans papier ou capot ouvert              | L’agent renvoie `failed` avec la raison. La caisse propose « Réimprimer » une fois le problème réglé.                                                                       |
| Agent planté après l’impression, avant le résultat  | Le travail reste `sent`. Au redémarrage, l’agent consulte son journal local des travaux imprimés (petit fichier) et confirme sans réimprimer.                               |
| Plantage entre l’envoi à l’imprimante et le journal | Cas résiduel : à la reconnexion, un travail `sent` depuis plus d’une minute est réimprimé **avec la mention « DUPLICATA »**. Le double reste possible, mais il est visible. |
| Ticket ancien jamais imprimé                        | Au-delà d’un délai (par exemple 10 minutes), le travail passe à `failed` au lieu d’être imprimé : le client est parti, le ticket sortirait pour la vente suivante.          |

Une imprimante ESC/POS ne confirme pas qu’un ticket est sorti. Écrire les octets sans erreur signifie seulement qu’ils ont été transmis. L’état lu par `DLE EOT` juste après l’impression (papier, capot) est le meilleur indice disponible.

## Rendu ESC/POS

Le service receipt garde la seule mise en page du ticket. Aujourd’hui, `apps/receipt/src/ticket.ts` construit directement des blocs pdfkit. Il faudrait en extraire un modèle neutre (lignes, alignement, gras, séparateurs, totaux), puis le rendre de deux façons :

- en PDF, pour l’email, comme aujourd’hui ;
- en ESC/POS, pour l’imprimante, selon le profil de `printers` : largeur en caractères (48 colonnes en 80 mm, 32 en 58 mm), table de caractères, coupe du papier (`GS V`), ouverture du tiroir (`ESC p`) si `open_drawer`.

Le texte doit être converti dans la table de caractères de l’imprimante, pas envoyé en UTF-8. Sinon, les accents s’impriment en « Ã© ».

Le logo du magasin (`store_logos`) peut être imprimé en image monochrome (`GS v 0`). Il vaut mieux le convertir une fois et le garder en cache, car cette conversion est coûteuse.

Les tests comparent les octets produits avec des fichiers de référence, comme `receipt.test.ts` le fait pour le contenu des PDF.

## Agent d’impression

- **Langage** : .NET, comme la balance, pour garder un seul outillage pour les programmes du poste de caisse. Contrairement à la balance, il n’est pas limité à macOS.
- **Configuration** : URL du serveur, jeton du poste et sortie vers l’imprimante, par variables d’environnement (comme `SCALE_ORIGINS`) :
  - `tcp://192.168.1.50:9100` pour une imprimante réseau ;
  - une file d’impression en mode RAW (CUPS sous macOS et Linux, spouleur Windows) pour une imprimante USB : c’est plus simple et plus stable que d’écrire sur le périphérique USB directement.
- **Pas de port en écoute** : l’agent n’ouvre que des connexions sortantes. Il n’a ni CORS ni Private Network Access à gérer, contrairement à la balance.
- **Journal local** : les identifiants des derniers travaux imprimés, pour ne pas réimprimer après un redémarrage.
- **Démarrage automatique** : service `launchd` (macOS), `systemd` (Linux) ou service Windows, pour que l’impression ne dépende pas d’un terminal ouvert.

Option à garder en tête : réunir la balance et l’imprimante dans un même agent « poste de caisse ». À décider quand l’agent d’impression existera ; pour l’instant, deux outils séparés restent plus simples.

## Sécurité

- Le jeton du poste n’ouvre que les routes `/api/print/*`, pour son imprimante. Il ne permet ni de lire les ventes ni d’encaisser. Il est stocké haché, il peut être révoqué depuis l’administration, et sa révocation ferme le flux, comme `checkoff:sessions:revoked` pour les sessions.
- Le contenu ESC/POS contient les données d’une vente, mais pas de données de carte : la référence `PAY-…` n’est qu’un identifiant interne.
- Le flux passe par Caddy en HTTPS, comme le reste de l’API.

## Côté caisse et réglementation

Depuis le 1er août 2023 (loi AGEC), le ticket n’est plus imprimé d’office en France : il est proposé au client. La caisse affiche donc « Imprimer le ticket » après l’encaissement, à côté de l’envoi par email qui existe déjà, au lieu d’imprimer à chaque vente.

Pour choisir l’imprimante d’un poste, la première version peut garder l’imprimante choisie dans le navigateur (`localStorage`, réglage « Imprimante de ce poste »). Une version plus automatique ferait exposer par l’agent son identifiant sur `127.0.0.1`, comme la balance, mais elle ajoute du CORS pour un faible gain.

## Questions ouvertes

- Matériel retenu : USB seulement, ou USB + Ethernet (plus souple) ?
- Une imprimante par poste, ou une imprimante partagée par plusieurs caisses ?
- Faut-il aussi imprimer les factures et les rapports de clôture (ils sont aujourd’hui au format A4) ?
- Délai au-delà duquel un ticket non imprimé est abandonné.

## Étapes proposées

1. Rendu ESC/POS dans `apps/receipt`, à partir d’un modèle de ticket commun au PDF, avec tests sur fichiers de référence.
2. Tables `printers` et `print_jobs`, jeton de poste vérifié par la passerelle, routes `/api/print/*` et flux SSE dans l’API.
3. Agent `tools/receipt-printer`, testé d’abord avec une sortie fichier ou un émulateur ESC/POS, puis avec l’imprimante.
4. Boutons et états dans la caisse, administration des imprimantes.
5. Ouverture du tiroir-caisse et lecture de l’état de l’imprimante.
