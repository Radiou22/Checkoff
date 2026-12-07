import eslint from '@eslint/js';
import stylistic from '@stylistic/eslint-plugin';
import prettier from 'eslint-config-prettier';
import perfectionist from 'eslint-plugin-perfectionist';
import sonarjs from 'eslint-plugin-sonarjs';
import unicorn from 'eslint-plugin-unicorn';
import { defineConfig } from 'eslint/config';
import typescript from 'typescript-eslint';

/**
 * Règles communes à tous les paquets TypeScript du monorepo.
 * `nest.js` et `react.js` en héritent et n'ajoutent que ce qui est propre à leur environnement.
 */
export default defineConfig(
  eslint.configs.recommended,
  typescript.configs.strictTypeChecked,
  typescript.configs.stylisticTypeChecked,
  sonarjs.configs.recommended,
  unicorn.configs.recommended,
  perfectionist.configs['recommended-natural'],
  {
    languageOptions: {
      parserOptions: { projectService: true },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Une variable d'environnement vide (cas des valeurs par défaut de Compose) doit aussi
      // retomber sur la valeur par défaut : `||` reste autorisé pour les chaînes.
      '@typescript-eslint/prefer-nullish-coalescing': [
        'error',
        { ignorePrimitives: { string: true } },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      'perfectionist/sort-imports': [
        'error',
        {
          // Un groupe par provenance (paquets externes, paquets du monorepo, fichiers locaux) ;
          // les imports de types restent à côté des imports de valeurs de la même provenance.
          groups: [
            ['type', 'builtin', 'external'],
            ['internal-type', 'internal'],
            ['parent-type', 'sibling-type', 'index-type', 'parent', 'sibling', 'index'],
            'unknown',
          ],
          internalPattern: ['^@checkoff/.+'],
          newlinesBetween: 'always',
        },
      ],
      // Réordonner les déclarations d'un module placerait des classes avant leurs dépendances
      // (décorateurs Nest évalués au chargement) : l'ordre reste celui de la lecture.
      'perfectionist/sort-modules': 'off',
      // Doublons des règles TypeScript, qui connaissent déjà les conventions `_` et @deprecated.
      'sonarjs/no-unused-vars': 'off',
      // null est la valeur des colonnes SQL vides et des champs Zod nullable : l'interdire forcerait
      // des conversions null ↔ undefined à chaque frontière.
      'unicorn/no-null': 'off',
      // Les modules ESM du projet utilisent déjà await au niveau supérieur quand c'est possible ;
      // les points d'entrée Nest gardent un bootstrap explicite.
      'unicorn/prefer-top-level-await': 'off',
      // Les abréviations courantes du domaine (db, tx, req, props) restent lisibles.
      'unicorn/prevent-abbreviations': 'off',
    },
  },
  {
    // Fichiers de configuration en JavaScript ou hors des projets TypeScript.
    extends: [typescript.configs.disableTypeChecked],
    files: ['**/*.js', '**/vitest.config.ts'],
    rules: { 'sonarjs/no-hardcoded-passwords': 'off' },
  },
  {
    // Tests, harnais de test et client de démonstration : identifiants fictifs et assertions sur des réponses attendues.
    files: [
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/testing.ts',
      'packages/testing/**',
      'scripts/smoke.ts',
    ],
    rules: {
      // Les doubles de test n'implémentent qu'une partie des interfaces : les conversions sont voulues.
      '@typescript-eslint/no-unsafe-type-assertion': 'off',
      // Les doublures de fetch reproduisent la signature asynchrone et aiguillent sur l'URL.
      '@typescript-eslint/require-await': 'off',
      'sonarjs/cognitive-complexity': 'off',
      'sonarjs/no-hardcoded-passwords': 'off',
      'unicorn/no-await-expression-member': 'off',
    },
  },
  prettier,
  {
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/lines-between-class-members': [
        'error',
        'always',
        { exceptAfterSingleLine: true },
      ],
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', next: 'export', prev: '*' },
      ],
      '@stylistic/quotes': [
        'error',
        'single',
        { allowTemplateLiterals: 'never', avoidEscape: true },
      ],
      '@stylistic/spaced-comment': ['error', 'always'],
    },
  },
);
