# Rapport de sprint 1

## Sprint n° 1 — du 16 au 20 novembre 2026

**Objectif du sprint :** choisir le projet, le démarrer et mettre en place le dépôt GitHub.

**Participants :** Geoffrey Coutant (Product Owner, DevSecOps), Grégory David (Scrum Master, référent technique et UX/UI).

## Réalisations

| Élément                                                                                                                                                                                                                    | Responsable      | Statut                                                                        | Pull request                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| Choix du sujet : Checkoff, caisse de magasin web                                                                                                                                                                           | Grégory David    | Fait                                                                          | —                                                 |
| Dépôt GitHub, branches `main` et `develop`                                                                                                                                                                                 | Geoffrey Coutant | Fait                                                                          | —                                                 |
| Première version du back-end (Express, SQLite)                                                                                                                                                                             | Geoffrey Coutant | Abandonnée : remplacée par le monorepo NestJS, PR fermée sans fusion le 07/12 | [#1](https://github.com/Radiou22/Checkoff/pull/1) |
| Monorepo PNPM : API NestJS, front React, microservice PDF `receipt`, job runner BullMQ, PostgreSQL et Redis (US1.1 à US1.3, US2.1 à US2.3, US3.1 à US3.5, US4.1 à US4.5 du [cahier des charges](../cahier-des-charges.md)) | Geoffrey Coutant | Fait, PR ouverte vers `develop`                                               | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Documentation de l’architecture et de la démo multi-réplicas                                                                                                                                                               | Geoffrey Coutant | Fait                                                                          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| CI GitHub Actions : lint, build, couverture, vérification des Conventional Commits, démo Docker sur deux réplicas                                                                                                          | Geoffrey Coutant | Fait                                                                          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |

## Démonstration

- Ce qui a été montré au Product Owner : _à compléter_
- Recette du Product Owner : _à compléter_

## Indicateurs

| Indicateur                         | Valeur                     |
| ---------------------------------- | -------------------------- |
| Pull requests ouvertes             | 2 (#1, #2)                 |
| Pull requests fusionnées           | 0                          |
| Anomalies ouvertes (issues GitHub) | 0                          |
| Couverture                         | Non relevée pour ce sprint |

## Rétrospective

Aucune rétrospective n’a été tenue en fin de sprint 1. Le bilan de ce sprint a été fait lors de la rétrospective commune du 7 décembre : voir le [rapport du sprint 2](sprint-2.md).

## Risques et blocages

- _à compléter_
