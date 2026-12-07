import { defineConfig } from 'eslint/config';

import nest from '@checkoff/eslint/nest';
import react from '@checkoff/eslint/react';

export default defineConfig(
  { ignores: ['**/dist/**', '**/coverage/**', '**/coverage-v8/**', '**/node_modules/**'] },
  {
    extends: [nest],
    files: [
      'apps/api/**',
      'apps/job-runner/**',
      'apps/receipt/**',
      'packages/**',
      'scripts/**',
      '*.js',
    ],
  },
  { extends: [react], files: ['apps/front/**'] },
);
