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
  },
});
