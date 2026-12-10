# Balance trackpad

Service C# qui transforme le trackpad Force Touch d'un Mac en balance pour la caisse Checkoff. Il lit la pression par le framework privé `MultitouchSupport` de macOS (disposition des données reprise d'[OpenMultitouchSupport](https://github.com/Kyome22/OpenMultitouchSupport), licence MIT) et la diffuse en grammes, comme [TrackWeight](https://github.com/KrishKrosh/TrackWeight).

Prérequis : macOS, trackpad Force Touch, .NET 11.

```sh
dotnet run -c Release --project tools/trackpad-scale
```

- `GET /scale/events` : flux Server-Sent Events, cinq lectures par seconde, au format `{ "grams": 742, "stable": true, "touching": true }`.
- Écoute sur `127.0.0.1:5899` uniquement (`SCALE_PORT` pour changer le port). La passerelle Caddy le relaie sous `/scale/` aux sessions ouvertes.

Le trackpad ne mesure rien sans un doigt posé : la caisse pèse d'abord le doigt seul, puis le doigt et l'aliment, et garde la différence. Ce n'est pas un instrument de pesage homologué.
