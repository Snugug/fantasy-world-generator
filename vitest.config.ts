import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@fantasy-maps/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@fantasy-maps/generator': path.resolve(__dirname, 'packages/generator/src/index.ts'),
      '@fantasy-maps/tiles': path.resolve(__dirname, 'packages/tiles/src/index.ts'),
      '@fantasy-maps/renderer': path.resolve(__dirname, 'packages/renderer/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    // A worker loads the generator (some seventy modules) once and runs its test files one after
    // another on it, instead of loading it afresh for each of ninety files. Test files therefore
    // share module state within a worker: a shared world (helpers/rail-worlds.ts) is only read, and
    // a test that changes a world works on a copy.
    pool: 'forks',
    poolOptions: { forks: { isolate: false } },
    // Time budgets are reported, not tested (`pnpm bench`): on a shared machine the clock measures
    // the machine's load as much as the code (owner, 2026-11-27).
    benchmark: { include: ['packages/*/test/**/*.bench.ts'] },
    // `pnpm test:coverage`. It starts with no worlds kept and runs each test file on its own, as
    // V8 counts wrongly across files that share a worker and a world read back from disk runs none
    // of the generator.
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      reporter: ['text-summary', 'json-summary'],
    },
  },
});
