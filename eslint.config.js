import { defineConfig } from 'eslint/config';

import nest from '@checkoff/eslint/nest';
import react from '@checkoff/eslint/react';

export default defineConfig(
  { ignores: ['**/dist/**', '**/coverage/**', '**/coverage-v8/**', '**/node_modules/**'] },
  {
    extends: [nest],
    files: [
      'apps/api/**',
      'apps/articles/**',
      'apps/job-runner/**',
      'apps/payment/**',
      'apps/receipt/**',
      'apps/stock/**',
      'apps/users/**',
      'packages/**',
      'scripts/**',
      '*.js',
    ],
  },
  { extends: [react], files: ['apps/front/**'] },
);
