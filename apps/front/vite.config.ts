import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': process.env.DEV_API_URL || 'http://127.0.0.1:8080',
    },
  },
  test: {
    coverage: {
      exclude: ['src/main.tsx'],
      include: ['src/**/*.{ts,tsx}'],
      reporter: ['text', 'lcov', 'html'],
    },
    environment: 'jsdom',
  },
});
