# Organisation du projet

## Membres et rôles

> À compléter par l’équipe en début de projet. Rappels de la majeure : 4 à 5 membres, on ne peut pas être à la fois Product Owner et Scrum Master, et chacun développe aussi (front, back ou fullstack, de préférence fullstack).

| Membre        | Compte GitHub | Rôle organisationnel ou opérationnel | Développement | Parties du code présentées en soutenance |
| ------------- | ------------- | ------------------------------------ | ------------- | ---------------------------------------- |
| _à compléter_ | `Radiou22`    | _à compléter_                        | _à compléter_ | _à compléter_                            |
| _à compléter_ | _à compléter_ | _à compléter_                        | _à compléter_ | _à compléter_                            |
| _à compléter_ | _à compléter_ | _à compléter_                        | _à compléter_ | _à compléter_                            |
| _à compléter_ | _à compléter_ | _à compléter_                        | _à compléter_ | _à compléter_                            |

Rôles à attribuer :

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
- `develop` reçoit les pull requests des branches de fonctionnalité (`feat/…`, `fix/…`, `docs/…`).
- Chaque commit suit les [Conventional Commits](https://www.conventionalcommits.org/fr/) : `type(portée): description`, par exemple `feat(api): add authentication feature (#231)`. La CI refuse une pull request qui contient un commit non conforme.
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
