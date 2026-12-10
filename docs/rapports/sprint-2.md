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
| Rapports de sprint et tableau des rôles                                                                                                         | Geoffrey Coutant                | Fait le 07/12 | [#4](https://github.com/Radiou22/Checkoff/pull/4) |
| Préparation de la soutenance                                                                                                                    | Geoffrey Coutant, Grégory David | À faire       | —                                                 |

## Réalisations du 7 au 10 décembre

| Élément                                                                                                | Responsable      | Statut                  | Pull request                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------ | ---------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bloquer les PR sous 90 % de couverture et publier la couverture par fichier                            | Geoffrey Coutant | Fait le 07/12           | [#5](https://github.com/Radiou22/Checkoff/pull/5)                                                                                                                                                              |
| Documenter les préfixes de branche et les règles de protection de `main` et `develop`                  | Geoffrey Coutant | Fait le 07/12           | [#7](https://github.com/Radiou22/Checkoff/pull/7)                                                                                                                                                              |
| Scan des produits et paramètres du magasin sur le ticket                                               | Grégory David    | Fait le 07/12           | [#9](https://github.com/Radiou22/Checkoff/pull/9)                                                                                                                                                              |
| Photo du produit Open Food Facts à la création d’un article                                            | Geoffrey Coutant | Fait le 07/12           | [#10](https://github.com/Radiou22/Checkoff/pull/10)                                                                                                                                                            |
| Découpage en microservices `users`, `articles`, `stock` et `payment`                                   | Geoffrey Coutant | Fait le 08/12           | [#11](https://github.com/Radiou22/Checkoff/pull/11)                                                                                                                                                            |
| Rapport de clôture journalier et choix des files avec `JOB_QUEUES`                                     | Geoffrey Coutant | Fait le 08/12           | [#13](https://github.com/Radiou22/Checkoff/pull/13)                                                                                                                                                            |
| Sessions vérifiées gardées en cache Redis et révoquées immédiatement (US1.3)                           | Geoffrey Coutant | Fait le 08/12           | [#14](https://github.com/Radiou22/Checkoff/pull/14)                                                                                                                                                            |
| Écran de caisse découpé en un hook et des composants purs                                              | Geoffrey Coutant | Fait le 08/12           | [#15](https://github.com/Radiou22/Checkoff/pull/15)                                                                                                                                                            |
| Correctifs : contrôle du code de carte, référence de paiement sur le ticket                            | Geoffrey Coutant | Fait le 08/12           | [#16](https://github.com/Radiou22/Checkoff/pull/16), [#17](https://github.com/Radiou22/Checkoff/pull/17)                                                                                                       |
| Rapport de la caisse envoyé à sa clôture (US3.6)                                                       | Geoffrey Coutant | Fait le 08/12           | [#18](https://github.com/Radiou22/Checkoff/pull/18)                                                                                                                                                            |
| Lint des microservices `articles`, `payment`, `stock` et `users`                                       | Geoffrey Coutant | Fait le 08/12           | [#20](https://github.com/Radiou22/Checkoff/pull/20)                                                                                                                                                            |
| Temps réel : envois et stock poussés en direct par SSE (US2.6, US4.5)                                  | Geoffrey Coutant | Fait le 08/12           | [#21](https://github.com/Radiou22/Checkoff/pull/21)                                                                                                                                                            |
| Facture émise obligatoire avant son envoi                                                              | Grégory David    | Fait le 08/12           | [#24](https://github.com/Radiou22/Checkoff/pull/24)                                                                                                                                                            |
| Cartes de fidélité clients : nom, code généré, carte PDF, page d’administration (US4.3, US4.6, US4.7)  | Grégory David    | Fait le 08/12           | [#25](https://github.com/Radiou22/Checkoff/pull/25)                                                                                                                                                            |
| Charte graphique de l’interface et création de carte par l’administrateur                              | Grégory David    | Fait le 08/12           | [#26](https://github.com/Radiou22/Checkoff/pull/26), intégrée par [#25](https://github.com/Radiou22/Checkoff/pull/25)                                                                                          |
| PR #22 et #23 découpées par type de commit (`fix`, `feat`) et branches renommées selon les conventions | Geoffrey Coutant | Fait le 08/12           | [#24](https://github.com/Radiou22/Checkoff/pull/24) à [#26](https://github.com/Radiou22/Checkoff/pull/26)                                                                                                      |
| CI lancée sur toutes les PR, y compris les PR empilées                                                 | Geoffrey Coutant | Fait le 08/12           | [#27](https://github.com/Radiou22/Checkoff/pull/27)                                                                                                                                                            |
| Intégrations de `develop` dans `main`                                                                  | Geoffrey Coutant | Fait les 07/12 et 08/12 | [#6](https://github.com/Radiou22/Checkoff/pull/6), [#8](https://github.com/Radiou22/Checkoff/pull/8), [#12](https://github.com/Radiou22/Checkoff/pull/12), [#19](https://github.com/Radiou22/Checkoff/pull/19) |
| Documentation des cartes de fidélité (base de données, cahier des charges, architecture)               | Geoffrey Coutant | En revue                | [#28](https://github.com/Radiou22/Checkoff/pull/28)                                                                                                                                                            |

## Démonstration

- Ce qui a été montré au Product Owner : _à compléter_
- Recette du Product Owner : _à compléter_

## Indicateurs

| Indicateur                                                 | Valeur                                                                                                                                     |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Couverture des lignes : API / front / job runner / receipt | 7 décembre : 98,8 % / 91,2 % / 94,7 % / 100 % ; 10 décembre : 98,7 % / 94,2 % / 96,4 % / 100 %                                             |
| Pull requests fusionnées                                   | 7 décembre : 2 (#2 vers `develop`, #3 vers `main`) ; 10 décembre : 24 depuis le début du sprint, dont 5 vers `main` (#3, #6, #8, #12, #19) |
| Anomalies ouvertes (issues GitHub)                         | 0 au 10 décembre                                                                                                                           |
| CI sur `develop` après fusion                              | Verte au 10 décembre                                                                                                                       |

## Rétrospective

Rétrospective tenue le 7 décembre par Geoffrey Coutant et Grégory David, sur l’ensemble du projet depuis le sprint 1 : avancement du projet et point sur ce que chacun a réalisé de son côté.

| À garder      | À améliorer   | Actions pour la suite (responsable) |
| ------------- | ------------- | ----------------------------------- |
| _à compléter_ | _à compléter_ | _à compléter_                       |

## Risques et blocages

- `main` n’a pas encore reçu #20, #21, #24, #25 et #27 : une intégration de `develop` dans `main` reste à faire avant le rendu.
- _à compléter_
