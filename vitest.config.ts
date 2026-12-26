import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const localForks = Math.min(8, Math.max(4, os.availableParallelism?.() ?? os.cpus().length));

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
    testTimeout: 90_000,
    hookTimeout: 60_000,
    teardownTimeout: 30_000,
    maxConcurrency: 8,
    pool: 'forks',
    poolOptions: {
      forks: {
        maxForks: process.env.CI ? 2 : localForks,
      },
    },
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
