import { defineConfig } from 'eslint/config';
import globals from 'globals';

import base from './base.js';

/** Applications et paquets Node : API NestJS, job runner, microservice receipt, contrats, infra. */
export default defineConfig(base, {
  languageOptions: { globals: globals.node },
  rules: {
    // L'injection de dépendances de Nest lit les types des constructeurs à l'exécution :
    // ces imports doivent rester des imports de valeur.
    '@typescript-eslint/consistent-type-imports': 'off',
    // Les modules Nest sont des classes vides portées par leurs décorateurs.
    '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    // Nest déclare ses options sous forme de classes (NestApplicationContextOptions…) remplies par
    // des littéraux d'objet.
    '@typescript-eslint/no-unsafe-class-instance-assignment': 'off',
    // Les services exposent des méthodes find() qui ne sont pas des Array#find.
    'unicorn/no-array-callback-reference': 'off',
    'unicorn/no-array-method-this-argument': 'off',
  },
});
