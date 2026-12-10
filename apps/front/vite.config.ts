import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': process.env.DEV_API_URL || 'http://127.0.0.1:8080',
      // Balance trackpad, relayée par la passerelle comme en production.
      '/scale': process.env.DEV_API_URL || 'http://127.0.0.1:5899',
    },
  },
  test: {
    coverage: {
      exclude: ['src/main.tsx'],
      include: ['src/**/*.{ts,tsx}'],
      reporter: ['text', 'lcov', 'html', 'json-summary'],
      // Seuil du projet : 90 % des lignes et des instructions, sinon la CI échoue et la PR est bloquée.
      // Branches et fonctions : plancher au niveau actuel pour interdire toute régression.
      thresholds: { branches: 80, functions: 70, lines: 90, statements: 90 },
    },
    environment: 'jsdom',
    // Les parcours complets de la caisse durent environ 1 s en local, mais jusqu'à 5 fois plus
    // sur les runners de la CI instrumentés pour la couverture : le délai par défaut (5 s) ne suffit pas.
    testTimeout: 15_000,
  },
});
