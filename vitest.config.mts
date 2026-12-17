import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: [{ find: /^@nightops\/(shared|persistence|agents|workflows|integrations|reporting)$/, replacement: `${fileURLToPath(new URL('./packages/', import.meta.url))}$1/src/index.ts` }] },
  test: {
    // Leave capacity for the Git and Node subprocesses used by the Windows integration tests.
    ...(process.platform === 'win32' ? { maxWorkers: 2 } : {}),
    include: ['tests/**/*.test.ts', 'sandbox/deployment-service/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.{ts,tsx}', 'sandbox/deployment-service/src/**/*.ts'],
      reporter: ['text', 'lcov'],
    },
  },
});
