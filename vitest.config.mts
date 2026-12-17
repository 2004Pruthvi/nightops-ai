import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: [{ find: /^@nightops\/(shared|persistence|agents|workflows|integrations)$/, replacement: `${fileURLToPath(new URL('./packages/', import.meta.url))}$1/src/index.ts` }] },
  test: {
    include: ['tests/**/*.test.ts', 'sandbox/deployment-service/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.{ts,tsx}', 'sandbox/deployment-service/src/**/*.ts'],
      reporter: ['text', 'lcov'],
    },
  },
});
