import { defineConfig } from 'vitest/config';
import os from 'node:os';
import path from 'node:path';

// Cap default concurrency so parallel Vitest forks do not saturate E-cores or exhaust RAM when
// multiple agent sessions run on the same machine; override with FM_TEST_WORKERS.
const defaultMaxWorkers =
  Number(process.env.FM_TEST_WORKERS) || Math.min(4, Math.max(1, Math.floor(os.availableParallelism() / 3)));

export default defineConfig({
  resolve: {
    alias: [
      { find: '@fantasy-maps/core', replacement: path.resolve(__dirname, 'packages/core/src/index.ts') },
      { find: '@fantasy-maps/worldgen', replacement: path.resolve(__dirname, 'packages/worldgen/src/index.ts') },
      { find: '@fantasy-maps/tiles', replacement: path.resolve(__dirname, 'packages/tiles/src/index.ts') },
      { find: '@fantasy-maps/renderer', replacement: path.resolve(__dirname, 'packages/renderer/src/index.ts') },
      // The generator's thread helper needs Web Workers, which Node lacks (see the stand-in).
      {
        find: /^\.\/snippets\/wasm-bindgen-rayon-[^/]+\/src\/workerHelpers\.js$/,
        replacement: path.resolve(__dirname, 'packages/worldgen/test/rayon-workers-node.ts'),
      },
    ],
  },
  test: {
    include: ['packages/*/test/**/*.test.ts'],
    setupFiles: ['packages/worldgen/test/setup-wasm.ts', 'packages/tiles/test/setup-tile-bundle.ts'],
    // A worker loads the generator once and runs its test files one after another on it, instead of
    // loading it afresh for each of ninety files. Test files therefore share module state within a
    // worker: a shared world (helpers/rail-worlds.ts) is only read, and a test that changes a world
    // works on a copy.
    pool: 'forks',
    minWorkers: 1,
    maxWorkers: defaultMaxWorkers,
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
