# Balance trackpad

Service C# qui transforme le trackpad Force Touch d'un Mac en balance pour la caisse Checkoff. Il lit la pression par le framework privé `MultitouchSupport` de macOS (disposition des données reprise d'[OpenMultitouchSupport](https://github.com/Kyome22/OpenMultitouchSupport), licence MIT) et la diffuse en grammes, comme [TrackWeight](https://github.com/KrishKrosh/TrackWeight).

Prérequis : macOS, trackpad Force Touch, .NET 11.

```sh
dotnet run -c Release --project tools/trackpad-scale
```

- `GET /scale/events` : flux Server-Sent Events, cinq lectures par seconde, au format `{ "grams": 742, "stable": true, "touching": true }`.
- Écoute sur `127.0.0.1:5899` uniquement : la caisse le lit directement depuis le navigateur de ce Mac, qu’elle soit servie en local ou en ligne. Garder ce port, que la caisse attend.
- `SCALE_ORIGINS` : sites de caisse autorisés à lire le poids (CORS), séparés par des virgules. Par défaut `https://localhost:8443,https://127.0.0.1:8443,http://localhost:5180` ; un autre site reçoit 403. Pour une caisse en ligne : `SCALE_ORIGINS=https://caisse.exemple.fr`.

Le trackpad ne mesure rien sans un doigt posé : la caisse pèse d'abord le doigt seul, puis le doigt et l'aliment, et garde la différence. Ce n'est pas un instrument de pesage homologué.
