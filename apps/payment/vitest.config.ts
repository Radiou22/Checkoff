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
      reporter: ['text', 'lcov', 'html', 'json-summary'],
      // Seuil du projet : 90 % des lignes et des instructions, sinon la CI échoue et la PR est bloquée.
      // Branches et fonctions : plancher au niveau actuel pour interdire toute régression.
      thresholds: { branches: 80, functions: 90, lines: 90, statements: 90 },
    },
    hookTimeout: 30_000,
  },
});
