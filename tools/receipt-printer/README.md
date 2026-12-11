# Imprimante de tickets

Service C# qui reçoit le ticket de caisse au format ESC/POS et l'envoie à l'imprimante thermique USB du poste de caisse (papier 80 mm, 48 colonnes, page de code PC858, coupe partielle à la fin).

Prérequis : .NET 11.

```sh
dotnet run -c Release --project tools/receipt-printer
```

- `POST /printer/print` : corps `application/octet-stream`, le ticket ESC/POS rendu par `GET /api/checkouts/:id/documents/ticket/escpos`. Réponse `204` une fois imprimé, `502` si l'imprimante refuse, `415` pour un autre type de corps. Un seul ticket est imprimé à la fois.
- `GET /printer/status` : `{ "mode": "virtual", "ready": true }`.
- Écoute sur `127.0.0.1:5898` uniquement (`PRINTER_PORT`) : la caisse l'appelle depuis le navigateur de ce poste, qu'elle soit servie en local ou en ligne. Garder ce port, que la caisse attend.
- `PRINTER_ORIGINS` : sites de caisse autorisés à imprimer (CORS), séparés par des virgules. Par défaut `https://localhost:8443,https://127.0.0.1:8443,http://localhost:5180` ; un autre site reçoit 403.

## Destination (`PRINTER_TARGET`)

| Valeur                   | Destination                                                                                                                               |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| vide ou `virtual`        | Imprimante virtuelle : chaque ticket est enregistré dans `PRINTER_VIRTUAL_FOLDER` (`tickets/` par défaut), en `.bin` et en aperçu `.txt`. |
| `cups:NomDeLImprimante`  | Imprimante déclarée dans CUPS (macOS, Linux), envoi brut sans pilote : `lp -d NomDeLImprimante -o raw`.                                   |
| chemin d'un périphérique | Écriture directe sur le périphérique, par exemple `/dev/usb/lp0` sous Linux.                                                              |

Sous macOS, déclarer l'imprimante USB dans Réglages Système > Imprimantes et scanners, avec le pilote générique, puis lire son nom de file avec `lpstat -p`. Windows n'est pas encore pris en charge.

Si l'imprimante est injoignable, la caisse garde la vente encaissée et propose le ticket PDF en dernier recours.
