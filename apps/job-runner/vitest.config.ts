import { defineConfig } from 'vitest/config';

import { decoratorMetadata } from '@checkoff/testing/vite-plugin';

export default defineConfig({
  // Les décorateurs Nest ont besoin des métadonnées de types : tsc remplace esbuild.
  esbuild: false,
  plugins: [decoratorMetadata()],
  test: {
    coverage: {
      exclude: ['src/**/*.test.ts'],
      include: ['src/**/*.ts'],
      reporter: ['text', 'lcov', 'html'],
    },
    hookTimeout: 30_000,
  },
});
