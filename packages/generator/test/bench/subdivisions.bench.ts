// Subdivisions generation benchmark on a default 32k-cell world.
// Run: pnpm vitest bench --run packages/generator/test/bench/subdivisions.bench.ts
import { bench, describe } from 'vitest';
import { generateSubdivisions, generateWorld } from '../../src/index.js';

const world = generateWorld(
  { worldSeed: 2026, template: 'continents', targetCellCount: 32_000 },
  { stopBeforeTransport: true },
);

describe('subdivisions generation performance (32k cells)', () => {
  bench(
    'generateSubdivisions(32k continents)',
    () => {
      generateSubdivisions(world);
    },
    { iterations: 15, time: 0 },
  );
});
