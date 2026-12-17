import { describe, expect, it } from 'vitest';
import { rayonThreadsFor, wasmThreadBudget } from '../src/worker/wasm-thread-budget.js';

describe('the Rayon thread budget of the generator workers', () => {
  it('starts at most hardwareConcurrency threads across the world worker and the tile workers, each pool at least one', () => {
    for (let cores = 2; cores <= 64; cores++) {
      const b = wasmThreadBudget(cores);
      expect(b.world).toBeGreaterThanOrEqual(1);
      expect(b.tile).toBeGreaterThanOrEqual(1);
      expect(b.tileWorkers).toBeGreaterThanOrEqual(1);
      expect(b.world + b.tileWorkers * b.tile).toBeLessThanOrEqual(cores);
    }
  });

  it('refuses a worker it has no share for', () => {
    expect(() => rayonThreadsFor('', 8)).toThrow(/No thread share/);
  });
});
