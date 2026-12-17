import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The worker's shared state, as the readiness module reads it; the index itself is a stand-in.
const state = vi.hoisted(() => ({
  currentState: { now: null as object | null },
  firstTilesReady: { now: false },
  pendingTileQueue: [] as unknown[],
  poolSlots: { now: [] as Array<{ busyJob: unknown }> },
  spatialIndex: { now: null as object | null },
}));
vi.mock('../src/worker/world.worker/resolve-rural-site-geometry.js', () => ({
  ...state,
  resolveRuralSiteGeometry: () => null,
  resolveSettlementGeometry: () => null,
}));
vi.mock('@fantasy-maps/tiles', () => ({
  SpatialQueryEngine: class {
    readonly built = true;
  },
}));

// Test files share their worker's modules (vitest.config.ts, isolate: false). A file that ran the
// real world worker before this one leaves the readiness module bound to the real shared state,
// which the stand-ins above never reach; so the modules are read afresh here, and dropped again
// after, so no later file is handed these stand-ins.
vi.resetModules();
const { settleHitIndexIfReady, whenHitIndexReady } = await import('../src/worker/world.worker/hit-index-readiness.js');
afterAll(() => {
  vi.resetModules();
});

beforeEach(() => {
  state.currentState.now = {};
  state.firstTilesReady.now = false;
  state.pendingTileQueue.length = 0;
  state.poolSlots.now = [{ busyJob: { id: 1 } }];
  state.spatialIndex.now = null;
});

describe('a hit test asked while the first tiles are compiling', () => {
  it('waits for the spatial index and gets it once the tiles are done, not "nothing here"', async () => {
    let index: unknown = null;
    void whenHitIndexReady().then((i) => (index = i));
    await Promise.resolve();
    expect(index).toBeNull();
    expect(state.spatialIndex.now).toBeNull();

    state.firstTilesReady.now = true;
    state.poolSlots.now = [{ busyJob: null }];
    settleHitIndexIfReady();
    await Promise.resolve();
    expect(index).toBe(state.spatialIndex.now);
    expect(index).not.toBeNull();
  });

  it('does not build the index before first paint, even with no tile being compiled', async () => {
    state.poolSlots.now = [{ busyJob: null }];
    let index: unknown = null;
    void whenHitIndexReady().then((i) => (index = i));
    settleHitIndexIfReady();
    await Promise.resolve();
    expect(index).toBeNull();
    expect(state.spatialIndex.now).toBeNull();
  });

  it('is answered at once when the index already exists', async () => {
    const built = {};
    state.spatialIndex.now = built;
    await expect(whenHitIndexReady()).resolves.toBe(built);
  });
});
