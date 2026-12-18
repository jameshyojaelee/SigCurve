import { defineConfig } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@sigcurve\/stat-core$/, replacement: path.resolve(rootDir, 'packages/stat-core/src/index.ts') },
      { find: /^@sigcurve\/stat-core\/schema$/, replacement: path.resolve(rootDir, 'packages/stat-core/src/schema/index.ts') },
      { find: /^@sigcurve\/stat-data$/, replacement: path.resolve(rootDir, 'packages/stat-data/src/index.ts') },
      { find: /^@sigcurve\/mcp-server$/, replacement: path.resolve(rootDir, 'packages/mcp-server/src/index.ts') },
      { find: /^@sigcurve\/cli$/, replacement: path.resolve(rootDir, 'packages/cli/src/index.ts') },
    ],
  },
  test: {
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: [
      'packages/*/test/**/*.test.ts',
      'packages/*/src/**/*.test.ts',
      'apps/*/test/**/*.test.{ts,tsx}',
      'apps/*/src/**/*.test.{ts,tsx}',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**'],
    environment: 'node',
  },
});
