import { defineConfig } from 'vitest/config';

import { decoratorMetadata } from '@checkoff/testing/vite-plugin';

export default defineConfig({
  // Les décorateurs Nest ont besoin des métadonnées de types : tsc remplace esbuild.
  esbuild: false,
  plugins: [decoratorMetadata()],
  test: {
    coverage: {
      // Tout le code de l'API est mesuré. Les exclusions ponctuelles sont signalées dans le code
      // par des commentaires `v8 ignore` justifiés ; testing.ts est le harnais des tests.
      exclude: ['src/**/*.test.ts', 'src/testing.ts'],
      include: ['src/**/*.ts'],
      reporter: ['text', 'lcov', 'html'],
    },
    // Chaque fichier démarre une API complète sur sa propre base : on laisse le temps au démarrage.
    hookTimeout: 30_000,
  },
});
