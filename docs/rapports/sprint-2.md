# Rapport de sprint 2

## Sprint n° 2 — du 7 au 11 décembre 2026 (en cours)

**Objectif du sprint :** finir le développement de la caisse avec toutes les fonctionnalités prévues, en respectant les conventions de code imposées par la majeure.

**Participants :** Geoffrey Coutant (Product Owner, DevSecOps), Grégory David (Scrum Master, référent technique et UX/UI).

## Réalisations au 7 décembre

| Élément                                                                                                                                         | Responsable                     | Statut        | Pull request                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------- | ------------------------------------------------- |
| Rétrospective commune et point d’avancement                                                                                                     | Geoffrey Coutant, Grégory David | Fait le 07/12 | —                                                 |
| Configurations ESLint `base`, `nest` et `react` avec les jeux de règles imposés (typescript-eslint, sonarjs, unicorn, perfectionist, stylistic) | Geoffrey Coutant                | Fait          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Import de produits Open Food Facts (US2.4)                                                                                                      | Geoffrey Coutant                | Fait          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Refus d’écraser un stock modifié par une vente pendant la saisie (US2.5)                                                                        | Geoffrey Coutant                | Fait          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Tests d’intégration de l’API, du job runner et du microservice `receipt` sur PostgreSQL, Redis et Mailpit                                       | Geoffrey Coutant                | Fait          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Documentation : cahier des charges, base de données, organisation, modèles de rapport                                                           | Geoffrey Coutant                | Fait          | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Mise en conformité de l’historique Git (commit initial renommé au format Conventional Commits)                                                  | Geoffrey Coutant                | Fait          | —                                                 |
| Revue et fusion de la PR #2 dans `develop`                                                                                                      | Grégory David                   | Fait le 07/12 | [#2](https://github.com/Radiou22/Checkoff/pull/2) |
| Intégration de `develop` dans `main` : PR ouverte et fusionnée par Grégory David, approuvée par Geoffrey Coutant                                | Grégory David, Geoffrey Coutant | Fait le 07/12 | [#3](https://github.com/Radiou22/Checkoff/pull/3) |
| Rapports de sprint et tableau des rôles                                                                                                         | Geoffrey Coutant                | En cours      | —                                                 |
| Préparation de la soutenance                                                                                                                    | Geoffrey Coutant, Grégory David | À faire       | —                                                 |

## Démonstration

- Ce qui a été montré au Product Owner : _à compléter_
- Recette du Product Owner : _à compléter_

## Indicateurs (7 décembre)

| Indicateur                                                 | Valeur                                |
| ---------------------------------------------------------- | ------------------------------------- |
| Couverture des lignes : API / front / job runner / receipt | 98,8 % / 91,2 % / 94,7 % / 100 %      |
| Pull requests fusionnées                                   | 2 (#2 vers `develop`, #3 vers `main`) |
| Anomalies ouvertes (issues GitHub)                         | 0                                     |
| CI sur `develop` après fusion                              | Verte                                 |

## Rétrospective

Rétrospective tenue le 7 décembre par Geoffrey Coutant et Grégory David, sur l’ensemble du projet depuis le sprint 1 : avancement du projet et point sur ce que chacun a réalisé de son côté.

| À garder      | À améliorer   | Actions pour la suite (responsable) |
| ------------- | ------------- | ----------------------------------- |
| _à compléter_ | _à compléter_ | _à compléter_                       |

## Risques et blocages

- _à compléter_
