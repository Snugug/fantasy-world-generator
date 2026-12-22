import type { WorldState } from '@fantasy-maps/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SdfGlyphAtlas } from '../src/lib/renderer/sdf-glyph-atlas.js';

const mockReleaseWorld = vi.fn();
const mockAttachWorldToRenderer = vi.fn();
const mockLoadCachedWorld = vi.fn();
const mockLoadCachedGlyphAtlas = vi.fn();
const mockWaitForWasmThreadPool = vi.fn();

vi.mock('virtual:world-cache-version', () => ({ default: 'test-v1' }));

vi.mock('@fantasy-maps/worldgen', () => ({
  computePolityGeoSummaries: vi.fn(() => []),
  computeTerritoryGeographySummaries: vi.fn(() => []),
  decodeWorldFromJsb: vi.fn(),
  extractNaturalLandmarks: vi.fn(() => ({
    naturalLandmarks: [],
    lakeNames: [],
    lakeOutlines: [],
    volcanoSacredReligionIds: [],
  })),
  generateWorld: vi.fn(),
  generateWorldAsync: vi.fn(),
  getCachedWorldJsbBytes: vi.fn(),
  getWorldJsbBytes: vi.fn(),
  hasResidentWorldHandle: vi.fn(() => false),
  hydrateDeferredWorldGeometry: vi.fn(),
  recomputeWorldClimate: vi.fn(),
  releaseWorld: (...args: unknown[]) => mockReleaseWorld(...args),
  rescaleWorldState: vi.fn(),
  synthesizeSettlementGeometry: vi.fn(),
  waitForWasmThreadPool: (...args: unknown[]) => mockWaitForWasmThreadPool(...args),
}));

vi.mock('../src/worker/world.worker/renderer-host.js', () => ({
  attachWorldToRenderer: (...args: unknown[]) => mockAttachWorldToRenderer(...args),
}));

vi.mock('../src/worker/world-cache.js', () => ({
  loadCachedWorld: (...args: unknown[]) => mockLoadCachedWorld(...args),
  saveCachedWorld: vi.fn(async () => {}),
}));

vi.mock('../src/worker/glyph-atlas-cache.js', () => ({
  loadCachedGlyphAtlas: (...args: unknown[]) => mockLoadCachedGlyphAtlas(...args),
  saveCachedGlyphAtlas: vi.fn(async () => {}),
}));

vi.mock('../src/lib/renderer/sdf-glyph-atlas.js', () => ({
  prewarmDefaultSdfGlyphs: vi.fn(),
  collectWorldAtlasCharset: vi.fn(() => 'abc'),
  buildSdfGlyphAtlas: vi.fn(() => ({ glyphs: new Map() })),
}));

const fakeAtlas = { glyphs: new Map() } as unknown as SdfGlyphAtlas;
const makeState = (id: number) => ({ meta: { seed: id } }) as unknown as WorldState;

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('world worker WASM handle release', () => {
  it('releases the previous active world handle when installing a new active world', async () => {
    const mod = await import('../src/worker/world.worker/world-state.js');
    const first = makeState(1);
    const second = makeState(2);

    mod.installActiveWorld(first, fakeAtlas);
    expect(mockAttachWorldToRenderer).toHaveBeenCalledWith(first, fakeAtlas);
    expect(mockReleaseWorld).not.toHaveBeenCalled();

    // Re-installing the exact same world reference must not release it.
    mod.installActiveWorld(first, fakeAtlas);
    expect(mockReleaseWorld).not.toHaveBeenCalled();

    // Replacing with a new world releases the previous one after attaching the new one.
    mod.installActiveWorld(second, fakeAtlas);
    expect(mockAttachWorldToRenderer).toHaveBeenLastCalledWith(second, fakeAtlas);
    expect(mockReleaseWorld).toHaveBeenCalledTimes(1);
    expect(mockReleaseWorld).toHaveBeenCalledWith(first);
  });

  it('releases a newly built world handle when a newer request supersedes buildWorld', async () => {
    vi.stubGlobal('self', { postMessage: vi.fn() });
    const stateMod = await import('../src/worker/world.worker/world-state.js');
    const openMod = await import('../src/worker/world.worker/open-kept-world.js');
    const staleWorld = makeState(10);

    vi.spyOn(stateMod.stages, 'buildAsync').mockImplementation(async () => {
      // Simulate a newer user request arriving while generation was in flight.
      stateMod.latestWorldRequestId.now = 2;
      return { state: staleWorld, resumedFrom: null };
    });

    stateMod.beginWorldRequest(1);
    await openMod.buildWorld({
      type: 'generate',
      requestId: 1,
      worldSeed: 10,
      params: { targetCellCount: 32_000, landmassTemplate: 'old-world' } as never,
    });

    expect(mockReleaseWorld).toHaveBeenCalledTimes(1);
    expect(mockReleaseWorld).toHaveBeenCalledWith(staleWorld);
    expect(mockAttachWorldToRenderer).not.toHaveBeenCalled();
  });

  it('releases a cached world handle when superseded during openKeptWorld', async () => {
    vi.stubGlobal('self', { postMessage: vi.fn() });
    const stateMod = await import('../src/worker/world.worker/world-state.js');
    const openMod = await import('../src/worker/world.worker/open-kept-world.js');
    const cachedWorld = makeState(20);

    mockLoadCachedWorld.mockResolvedValue(cachedWorld);
    mockLoadCachedGlyphAtlas.mockResolvedValue(fakeAtlas);
    mockWaitForWasmThreadPool.mockImplementation(async () => {
      stateMod.latestWorldRequestId.now = 99;
    });

    stateMod.beginWorldRequest(5);
    openMod.openKeptWorld(
      5,
      'recipe-key',
      'generate',
      { worldSeed: 20, params: {} as never },
      vi.fn(),
    );

    await vi.waitFor(() => {
      expect(mockReleaseWorld).toHaveBeenCalledWith(cachedWorld);
    });
    expect(mockAttachWorldToRenderer).not.toHaveBeenCalled();
  });
});
