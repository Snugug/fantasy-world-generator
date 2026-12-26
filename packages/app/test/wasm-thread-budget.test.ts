import { describe, expect, it } from 'vitest';
import { worldRayonThreads } from '../src/worker/wasm-thread-budget.js';

describe("the world worker's Rayon threads", () => {
  it('leave a core to the page, and are at least one and at most eight', () => {
    for (let cores = 2; cores <= 64; cores++) {
      const threads = worldRayonThreads(cores);
      expect(threads).toBeGreaterThanOrEqual(1);
      expect(threads).toBeLessThanOrEqual(Math.min(8, cores - 1));
    }
  });

  it('are three where the browser does not say how many cores there are', () => {
    expect(worldRayonThreads(undefined)).toBe(3);
  });
});
