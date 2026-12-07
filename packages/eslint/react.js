import react from 'eslint-plugin-react';
import hooks from 'eslint-plugin-react-hooks';
import { defineConfig } from 'eslint/config';
import globals from 'globals';

import base from './base.js';

/** Front React : règles React, hooks et composants purs. */
export default defineConfig(
  base,
  react.configs.flat.recommended,
  react.configs.flat['jsx-runtime'],
  hooks.configs['recommended-latest'],
  {
    languageOptions: { globals: globals.browser },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      'react/function-component-definition': [
        'error',
        { namedComponents: 'function-declaration', unnamedComponents: 'arrow-function' },
      ],
      'react/jsx-no-useless-fragment': 'error',
      'react/no-array-index-key': 'error',
      'react/no-danger': 'error',
      'react/prop-types': 'off',
      'react/self-closing-comp': 'error',
    },
    settings: { react: { version: 'detect' } },
  },
);
