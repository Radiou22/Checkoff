# Agent d'impression

Agent C# qui tourne sur le poste de caisse et imprime les tickets de son imprimante thermique (papier 80 mm, ESC/POS, 48 colonnes, page de code PC858, coupe partielle). Il n'écoute aucun port : il ouvre un flux sortant vers Checkoff, comme décrit dans [l'impression des tickets](../../docs/impression-tickets.md).

Prérequis : .NET 11, et le jeton `ckp_…` de l'imprimante, créé dans **Paramètres > Imprimantes de tickets**.

```sh
PRINTER_TOKEN=ckp_… dotnet run -c Release --project tools/receipt-printer
```

## Fonctionnement

1. `GET /api/print/events` (flux SSE, en-tête `Authorization: Bearer ckp_…`) : l'API envoie d'abord les travaux en attente, puis chaque nouveau travail (`event: job`, `data: {"id":"…"}`).
2. `GET /api/print/jobs/:id/content` : le ticket ESC/POS, imprimé tel quel.
3. `POST /api/print/jobs/:id/result` : `{ "state": "printed" }` ou `{ "state": "failed", "error": "…" }`.

Les tickets sortent un par un, dans l'ordre. Sans rien reçu pendant 60 s (l'API envoie un signe de vie toutes les 25 s), l'agent tient la connexion pour coupée et se reconnecte, avec un délai qui double jusqu'à 30 s. Les travaux manqués reviennent à la reconnexion. Un jeton refusé (imprimante révoquée) arrête l'agent.

Le journal local (`printed-jobs.txt`) garde les 1 000 derniers travaux imprimés : si l'agent tombe entre l'impression et sa réponse, il confirme le travail au redémarrage sans le réimprimer.

## Réglages

| Variable                 | Rôle                                                                                                                                       | Par défaut               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| `CHECKOFF_URL`           | Adresse de Checkoff.                                                                                                                       | `https://localhost:8443` |
| `PRINTER_TOKEN`          | Jeton de l'imprimante (`ckp_…`), obligatoire.                                                                                              | —                        |
| `CHECKOFF_CA_FILE`       | Certificat racine à accepter, pour la stack locale signée par Caddy (`/data/caddy/pki/authorities/local/root.crt` du conteneur `gateway`). | —                        |
| `PRINTER_TARGET`         | Destination des tickets (tableau ci-dessous).                                                                                              | imprimante virtuelle     |
| `PRINTER_VIRTUAL_FOLDER` | Dossier de l'imprimante virtuelle.                                                                                                         | `tickets`                |
| `PRINTER_JOURNAL`        | Fichier du journal local.                                                                                                                  | `printed-jobs.txt`       |

Pour la stack locale, le certificat racine se copie avec `docker compose cp gateway:/data/caddy/pki/authorities/local/root.crt caddy-root.crt`.

## Destination (`PRINTER_TARGET`)

| Valeur                   | Destination                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| vide ou `virtual`        | Imprimante virtuelle : chaque ticket est enregistré dans `PRINTER_VIRTUAL_FOLDER`, en `.bin` et en aperçu `.txt`. |
| `cups:NomDeLImprimante`  | Imprimante USB déclarée dans CUPS (macOS, Linux), envoi brut sans pilote : `lp -d NomDeLImprimante -o raw`.       |
| `tcp://hôte:9100`        | Imprimante réseau ESC/POS, octets bruts sur son port.                                                             |
| chemin d'un périphérique | Écriture directe sur le périphérique, par exemple `/dev/usb/lp0` sous Linux.                                      |

Sous macOS, déclarer l'imprimante USB dans Réglages Système > Imprimantes et scanners avec le pilote générique, puis lire son nom de file avec `lpstat -p`. Windows n'est pas encore pris en charge.

Si l'impression échoue, la caisse affiche l'erreur et le ticket PDF reste le dernier recours.
