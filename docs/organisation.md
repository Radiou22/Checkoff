# Organisation du projet

## Membres et rôles

Le groupe compte deux membres. Le PDF de la majeure prévoit 4 à 5 personnes « sauf accord » : les rôles sont donc cumulés, en respectant les règles de la majeure (personne n’est à la fois Product Owner et Scrum Master, et chacun développe).

| Membre           | Compte GitHub                                             | Rôles                                            | Développement | Parties du code présentées en soutenance |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------ | ------------- | ---------------------------------------- |
| Geoffrey Coutant | [`Radiou22`](https://github.com/Radiou22)                 | Product Owner, Référent DevSecOps                | Fullstack     | _à compléter_                            |
| Grégory David    | [`CacahueteSansSel`](https://github.com/CacahueteSansSel) | Scrum Master, Référent technique, Référent UX/UI | Fullstack     | _à compléter_                            |

Responsabilités de chaque rôle :

| Rôle               | Responsabilités                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Product Owner      | Rédige les epics et user stories du [cahier des charges](cahier-des-charges.md), arbitre les priorités, fait la recette fonctionnelle. |
| Scrum Master       | Organise les points hebdomadaires, suit l’avancement, gère les imprévus. N’est pas Product Owner.                                      |
| Référent DevSecOps | CI, Docker Compose, déploiement, sécurité (secrets, en-têtes, dépendances).                                                            |
| Référent technique | Architecture, revues de code, choix techniques.                                                                                        |
| Référent UX/UI     | Ergonomie et lisibilité de la caisse.                                                                                                  |

## Rituels

| Rituel                  | Fréquence              | Sortie                                                        |
| ----------------------- | ---------------------- | ------------------------------------------------------------- |
| Planification de sprint | Début de chaque sprint | User stories retenues, réparties dans l’outil de suivi        |
| Point quotidien         | Chaque séance          | [Rapport individuel quotidien](rapports/rapport-quotidien.md) |
| Revue et rétrospective  | Fin de chaque sprint   | [Rapport de sprint](rapports/rapport-sprint.md)               |
| Revue de code           | Chaque pull request    | Approbation d’un autre membre avant fusion                    |

## Flux Git

- `main` est la branche évaluée. Elle ne reçoit que des pull requests de `develop`, fusionnées par un commit de fusion GitHub (pas de squash, pas d’avance rapide).
- `develop` reçoit les pull requests des branches de travail, nommées d’après le type de Conventional Commits :
  `feat/…`, `fix/…`, `docs/…`, `ci/…`, etc.
- `archive/…` conserve du code abandonné qui n’a pas été fusionné (par exemple
  `archive/checkoff-backend-express`, l’ancien back Express/SQLite). Une branche d’archive n’est jamais fusionnée.
- Chaque commit suit les [Conventional Commits](https://www.conventionalcommits.org/fr/) : `type(portée): description`, par exemple `feat(api): add authentication feature (#231)`. La CI refuse une pull request qui contient un commit non conforme.
- `main` et `develop` sont protégées sur GitHub, administrateurs compris : une pull request ne peut être fusionnée
  que si la CI est verte (`checks`, `replicas`, `coverage (90 %)`), qu’un autre membre l’a approuvée et
  qu’aucun fil de discussion n’est ouvert. Push forcé et suppression de ces branches sont interdits.
- Préférer plusieurs petits commits à un gros commit. Chaque membre commite avec son propre compte GitHub.

Avant d’ouvrir une pull request :

```sh
pnpm build
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test:services
pnpm coverage
```
