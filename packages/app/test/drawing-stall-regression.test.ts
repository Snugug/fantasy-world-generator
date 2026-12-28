/**
 * Regression invariants for every systemic root cause behind `"Drawing the map"` (`first-tiles`)
 * stalls across back-to-back world generations, high-zoom templates (e.g. Atoll), mid-draw
 * viewport/style updates, throttled worker rAF, and template preview contention.
 */
import type { WorldState } from '@fantasy-maps/core';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-ver' }));
vi.mock('virtual:tile-cache-version', () => ({ default: 'test-tile-ver' }));

import { DEFAULT_TRANSPORT_TECH } from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import { DEFAULT_STAGE_WEIGHTS_MS, startProgress } from '../src/lib/loading-progress.js';
import { StudioRendererClient } from '../src/lib/renderer/studio-renderer-client.js';
import { worldStudioStoreHandleWorkerMessage } from '../src/lib/worldStore/world-studio-store-handle-worker-message.js';
import {
  worldStudioStoreFinishFirstTiles,
  worldStudioStoreStartFirstTiles,
} from '../src/lib/worldStore/world-studio-store-save-world.js';
import {
  worldStudioStoreClearFirstTilesTimer,
  worldStudioStoreNotifyPaintRendered,
} from '../src/lib/worldStore/world-studio-store-invalidate-settlement-geometry.js';
import type { WorldStudioStore } from '../src/lib/worldStore/world-studio-store.js';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../src/worker/protocol.js';

const mockEngine = {
  budgets: [] as number[],
  gpuDone: true,
  pendingTiles: 0,
  pendingTerrainTiles: 0,
  hasReadySites: false,
  previewCalls: 0,
  generateAsyncImpl: null as ((opts: unknown, hooks?: unknown) => Promise<WorldState>) | null,
};

function createFakeGpuEngine() {
  return new Proxy(
    {},
    {
      get: (_t, name) => {
        if (name === 'render_frame') {
          return (budget: number) => {
            mockEngine.budgets.push(budget);
            return mockEngine.pendingTiles;
          };
        }
        if (name === 'pending_terrain_tiles') return () => mockEngine.pendingTerrainTiles;
        if (name === 'has_ready_sites') return () => mockEngine.hasReadySites;
        if (name === 'poll_gpu_fence') return () => mockEngine.gpuDone;
        if (name === 'visible_symbols_snapshot') return () => new Float32Array(0);
        return () => undefined;
      },
    },
  );
}

function createWorldgenMock() {
  const fake = createFakeGpuEngine();
  return {
    GenerationCancelledError: class GenerationCancelledError extends Error {},
    attachWorldToRendererWasm: vi.fn(),
    getWasm: () => ({ BakeoffWebGl2GpuEngine: { new_context: () => fake } }),
    initWorldgen: () => Promise.resolve(),
    prewarmDefaultGlyphs: vi.fn(),
    releaseWorld: vi.fn(),
    waitForWasmThreadPool: () => Promise.resolve(),
    worldGlyphAtlas: () => ({ baseFontSize: 24, buffer: 3, glyphs: {} }),
    renderTemplatePreviewBatchRgba: () => {
      mockEngine.previewCalls++;
      return new Uint8Array(4 * 4 * 4);
    },
    hitTestWasm: () => null,
    computePolityGeoSummaries: () => ({}),
    computeTerritoryGeographySummaries: () => ({}),
    extractNaturalLandmarks: () => ({
      naturalLandmarks: [],
      lakeNames: {},
      lakeOutlines: {},
      volcanoSacredReligionIds: {},
    }),
    decodeWorldFromJsb: vi.fn(),
    generateWorld: vi.fn(),
    generateWorldAsync: (opts: unknown, hooks?: unknown) =>
      mockEngine.generateAsyncImpl
        ? mockEngine.generateAsyncImpl(opts, hooks)
        : Promise.resolve({} as WorldState),
    getCachedWorldJsbBytes: vi.fn(),
    getWorldJsbBytes: vi.fn(),
    hasResidentWorldHandle: () => false,
    hydrateDeferredWorldGeometry: vi.fn(),
    recomputeWorldClimate: vi.fn(),
    rescaleWorldState: vi.fn(),
    synthesizeSettlementGeometry: vi.fn(),
    renameWorldOnRenderer: vi.fn(),
    setFinishEdits: vi.fn(),
  };
}

type Frame = Extract<WorkerRequest, { type: 'renderFrame' }>;
type Rendered = Extract<WorkerResponse, { type: 'frameRendered' }>;

const frameReq = (frameSeq: number, extra: Partial<Frame> = {}): Frame => ({
  type: 'renderFrame',
  frameSeq,
  centerLon: 0,
  centerLat: 0,
  zoom: 4,
  widthCssPx: 1440,
  heightCssPx: 900,
  dpr: 1,
  ...extra,
});

function makeSummary(): WorldSummary {
  return {
    meta: {
      bounds: { minLon: -10, minLat: -10, maxLon: 10, maxLat: 10 },
      planetRadiusMeters: 6_371_000,
      params: { rotationQuarterTurns: 0, orientation: 'landscape' },
    },
    polities: [],
    provinces: [],
    municipalities: [],
    polityGeo: {},
    cultures: [],
    architecturalSpheres: [],
    religions: [],
    languages: [],
    namebaseNames: {},
    hasTectonics: false,
    volcanoes: [],
    ruralSites: [],
    settlements: [],
    riverCount: 0,
    routeCount: 0,
    glyphAtlas: { baseFontSize: 24, buffer: 3, glyphs: {} },
  } as unknown as WorldSummary;
}

function createHarnessBaseState(renderer: StudioRendererClient) {
  return {
    workerReadyMarked: true,
    resolveWorkerStarted: vi.fn(),
    activePipelineRequestId: 1,
    isGenerating: true,
    errorMessage: null as string | null,
    progress: startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, performance.now(), false),
    summary: null as WorldSummary | null,
    worldSeq: 0,
    tileEpoch: 1,
    builtSettings: null,
    builtTransportTech: { ...DEFAULT_TRANSPORT_TECH },
    rotationQuarterTurns: 0,
    orientation: 'landscape',
    landmassOrientation: 'landscape',
    flipHorizontal: false,
    flipVertical: false,
    worldTone: 'grounded',
    activeStyle: structuredClone(CLEAN_ATLAS_STYLE),
    frameNextWorldAfresh: false,
    pendingInitialCamera: null,
    pendingHitCoords: null,
    hitTestInFlight: false,
    minValidHitRequestId: 0,
    cursorLon: 0,
    cursorLat: 0,
    centerLon: 0,
    centerLat: 0,
    zoom: 4,
    viewportWidth: 1440,
    viewportHeight: 900,
    pendingTileCount: 0,
    visibleSymbolsVersion: 0,
    awaitingFirstPaint: false,
    hoverAfterFirstTiles: null as { lon: number; lat: number } | null,
    firstTilesTimer: null as ReturnType<typeof setTimeout> | null,
    firstTilesTargetSeq: null as number | null,
    targetCellCount: 32000,
    prewarmedSettlementIds: new Set<number>(),
    cityA11yCache: new Map(),
    cityA11yInFlight: new Set<number>(),
    pendingCaptures: new Map(),
    pendingTemplatePreviews: new Map(),
    renderedFingerprint: null as string | null,
    renderer,
    renderScheduler: null,
    nextRequestId: 10,
    constructor: { FIRST_TILES_TIMEOUT_MS: 10_000 },
  };
}

function createRealClientStoreHarness() {
  const posted: WorkerRequest[] = [];
  const fakeCanvas = { clientWidth: 1440, clientHeight: 900, width: 1440, height: 900 } as HTMLCanvasElement;
  const renderer = new StudioRendererClient({
    renderCanvas: fakeCanvas,
    initialStyle: structuredClone(CLEAN_ATLAS_STYLE),
    transport: {
      post: (msg) => posted.push(msg as WorkerRequest),
      captureRgba: () => Promise.reject(new Error('unused')),
    },
  });

  const store = {
    ...createHarnessBaseState(renderer),
    pipelineRouting: () => ({ activeRequestId: store.activePipelineRequestId, isGenerating: store.isGenerating }),
    syncRendererTransportLayers: vi.fn(),
    computeVisibleInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    syncCameraFromRenderer: () => {
      store.centerLon = renderer.camera.centerLon;
      store.centerLat = renderer.camera.centerLat;
      store.zoom = renderer.camera.zoom;
    },
    inspectAt: vi.fn(),
    ensureVisibleCityA11y: vi.fn(),
    saveCamera: vi.fn(),
    post: (req: WorkerRequest) => posted.push(req),
    clearFirstTilesTimer: () => worldStudioStoreClearFirstTilesTimer(store as unknown as WorldStudioStore),
    startFirstTiles: () => worldStudioStoreStartFirstTiles(store as unknown as WorldStudioStore),
    finishFirstTiles: (timedOut: boolean) =>
      worldStudioStoreFinishFirstTiles(store as unknown as WorldStudioStore, timedOut),
    notifyPaintRendered: () => worldStudioStoreNotifyPaintRendered(store as unknown as WorldStudioStore),
    maybeFinishFirstTiles: () => {
      if (store.firstTilesTimer === null || store.awaitingFirstPaint) return;
      if (store.pendingTileCount === 0) store.finishFirstTiles(false);
    },
  };

  return { store: store as unknown as WorldStudioStore, raw: store, renderer, posted };
}

describe('drawing-the-map stall regressions (renderer-host + worker)', () => {
  let posted: WorkerResponse[];
  let rafQueue: Array<() => void>;

  beforeEach(() => {
    // Test files share a Vitest fork (`isolate: false`): register the worldgen mock dynamically
    // and purge cached worker modules on teardown so real-worldgen tests never inherit mocked bindings.
    vi.resetModules();
    vi.doMock('@fantasy-maps/worldgen', createWorldgenMock);
    vi.useFakeTimers();
    mockEngine.budgets = [];
    mockEngine.gpuDone = true;
    mockEngine.pendingTiles = 0;
    mockEngine.pendingTerrainTiles = 0;
    mockEngine.hasReadySites = false;
    mockEngine.previewCalls = 0;
    mockEngine.generateAsyncImpl = null;
    posted = [];
    rafQueue = [];
    vi.stubGlobal('self', { postMessage: (m: WorkerResponse) => posted.push(m) });
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => rafQueue.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.doUnmock('@fantasy-maps/worldgen');
    vi.resetModules();
  });

  afterAll(() => {
    vi.doUnmock('@fantasy-maps/worldgen');
    vi.resetModules();
  });

  async function initAttachedHost() {
    const host = await import('../src/worker/world.worker/renderer-host.js');
    host.markWasmReady();
    host.handleAttachCanvas({
      type: 'attachCanvas',
      canvas: {} as OffscreenCanvas,
      widthCssPx: 1440,
      heightCssPx: 900,
      dpr: 1,
      styleId: 'clean-atlas',
      visibilityMaskLo: 0,
      visibilityMaskHi: 0,
    } as Extract<WorkerRequest, { type: 'attachCanvas' }>);
    return host;
  }

  it('does not pre-render on the previous world stale camera when attaching a second world back-to-back', async () => {
    const host = await initAttachedHost();
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    host.handleRenderFrame(frameReq(1, { firstOfWorld: true, zoom: 7.5 }));
    expect(mockEngine.budgets).toEqual([0]);

    // Attach world #2 while lastCamera is still world #1's zoom=7.5.
    mockEngine.budgets = [];
    rafQueue = [];
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    expect(rafQueue).toHaveLength(0);
    expect(mockEngine.budgets).toEqual([]);

    // Now the page frames world #2 at zoom=4.0 and requests firstOfWorld.
    host.handleRenderFrame(frameReq(2, { firstOfWorld: true, zoom: 4.0 }));
    expect(mockEngine.budgets).toEqual([0]);
    expect(posted.at(-1)).toMatchObject({ type: 'frameRendered', frameSeq: 2, pendingTiles: 0, pendingTerrainTiles: 0 });
  });

  it('reports pendingTerrainTiles=0 for lazy background cities and polls has_ready_sites without redundant redraws', async () => {
    const host = await initAttachedHost();
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    mockEngine.pendingTiles = 16;
    mockEngine.pendingTerrainTiles = 0;
    mockEngine.hasReadySites = false;

    host.handleRenderFrame(frameReq(5, { firstOfWorld: true, zoom: 7.25 }));
    expect(mockEngine.budgets).toEqual([0]);
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 5,
      pendingTiles: 16,
      pendingTerrainTiles: 0,
    });

    // While Rayon is compiling cities (hasReadySites=false), NO redundant WebGL2 redraws happen.
    vi.advanceTimersByTime(150);
    expect(mockEngine.budgets).toEqual([0]);
    expect(rafQueue).toHaveLength(0);

    // Once Rayon produces a ready city, site poll schedules a redraw and drains it cleanly.
    mockEngine.hasReadySites = true;
    mockEngine.pendingTiles = 0;
    vi.advanceTimersByTime(40);
    rafQueue.shift()?.();
    expect(mockEngine.budgets).toEqual([0, 4]);
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 5,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
  });

  it('settles an in-flight GPU fence via fallback timer even when worker rAF is paused/throttled', async () => {
    const host = await initAttachedHost();
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    mockEngine.gpuDone = false;

    host.handleRenderFrame(frameReq(3, { firstOfWorld: true }));
    expect(posted.at(-1)).toMatchObject({ type: 'frameRendered', frameSeq: 0, pendingTiles: 1 });

    // Simulate GPU completing while worker rAF is paused (never drain rafQueue).
    mockEngine.gpuDone = true;
    vi.advanceTimersByTime(60);
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 3,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
  });

  it('defers renderTemplatePreviews until first paint of a new world finishes', async () => {
    const host = await initAttachedHost();
    const { handleRequest } = await import('../src/worker/world.worker/handle-request.js');
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    expect(host.isFirstPaintPending()).toBe(true);

    handleRequest({
      type: 'renderTemplatePreviews',
      requestId: 99,
      templates: ['atoll'],
      width: 4,
      height: 4,
      spec: {
        seed: 2026,
        formatId: '16:9',
        orientation: 'landscape',
        landmassOrientation: 'landscape',
        rotationQuarterTurns: 0,
        flipHorizontal: false,
        flipVertical: false,
        targetCellCount: 5000,
      },
    });
    expect(mockEngine.previewCalls).toBe(0);

    // Completing first paint automatically drains the deferred preview request.
    host.handleRenderFrame(frameReq(1, { firstOfWorld: true }));
    vi.advanceTimersByTime(10);
    expect(mockEngine.previewCalls).toBe(1);
    expect(posted.some((m) => m.type === 'templatePreviews' && m.requestId === 99)).toBe(true);
  });

  it('remembers early firstOfWorld arriving before attachCanvas finishes and paints whole once attached', async () => {
    const host = await import('../src/worker/world.worker/renderer-host.js');
    host.markWasmReady();
    // World and page firstOfWorld arrive before canvas attaches.
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    host.handleRenderFrame(frameReq(7, { firstOfWorld: true, zoom: 3.5 }));
    expect(mockEngine.budgets).toEqual([]);

    host.handleAttachCanvas({
      type: 'attachCanvas',
      canvas: {} as OffscreenCanvas,
      widthCssPx: 1440,
      heightCssPx: 900,
      dpr: 1,
      styleId: 'clean-atlas',
      visibilityMaskLo: 0,
      visibilityMaskHi: 0,
    } as Extract<WorkerRequest, { type: 'attachCanvas' }>);

    expect(mockEngine.budgets).toEqual([0]);
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 7,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
  });

  it('clears stale pendingFirstOfWorld when a newer world attaches before attachCanvas completes', async () => {
    const host = await import('../src/worker/world.worker/renderer-host.js');
    host.markWasmReady();
    // World 1 attaches and receives firstOfWorld at its camera before attachCanvas arrives.
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    host.handleRenderFrame(frameReq(1, { firstOfWorld: true, zoom: 7.5 }));
    // World 2 supersedes World 1 before attachCanvas arrives.
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);

    host.handleAttachCanvas({
      type: 'attachCanvas',
      canvas: {} as OffscreenCanvas,
      widthCssPx: 1440,
      heightCssPx: 900,
      dpr: 1,
      styleId: 'clean-atlas',
      visibilityMaskLo: 0,
      visibilityMaskHi: 0,
    } as Extract<WorkerRequest, { type: 'attachCanvas' }>);

    // Must NOT paint World 2 using World 1's stale pendingFirstOfWorld/camera.
    expect(mockEngine.budgets).toEqual([]);
    expect(host.isFirstPaintPending()).toBe(true);

    // Once World 2's own firstOfWorld arrives, it paints whole and clears firstPaint.
    host.handleRenderFrame(frameReq(2, { firstOfWorld: true, zoom: 3.2 }));
    expect(mockEngine.budgets).toEqual([0]);
    expect(host.isFirstPaintPending()).toBe(false);
    expect(posted.at(-1)).toMatchObject({ type: 'frameRendered', frameSeq: 2, pendingTiles: 0 });
  });

  it('drains background cities via scheduleRenderFrame fallback timer even when worker rAF pauses', async () => {
    const host = await initAttachedHost();
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    mockEngine.pendingTiles = 4;
    mockEngine.pendingTerrainTiles = 0;
    mockEngine.hasReadySites = false;

    host.handleRenderFrame(frameReq(1, { firstOfWorld: true, zoom: 7.5 }));
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 1,
      pendingTiles: 4,
      pendingTerrainTiles: 0,
    });

    // Background cities finish while worker rAF is paused (never drain rafQueue).
    mockEngine.hasReadySites = true;
    mockEngine.pendingTiles = 0;
    vi.advanceTimersByTime(100);
    expect(posted.at(-1)).toMatchObject({
      type: 'frameRendered',
      frameSeq: 1,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
  });

  it('defers idle multi-template preview batches while renderer is busy and slices 1 template per turn', async () => {
    const host = await initAttachedHost();
    const { handleRequest } = await import('../src/worker/world.worker/handle-request.js');
    host.attachWorldToRenderer({ meta: { planetRadiusMeters: 6_371_000 } } as WorldState);
    mockEngine.gpuDone = false;
    handleRequest(frameReq(1, { firstOfWorld: true }));
    expect(host.isRendererBusy()).toBe(true);

    handleRequest({
      type: 'renderTemplatePreviews',
      requestId: 101,
      templates: ['continents', 'pangea', 'atoll'],
      width: 4,
      height: 4,
      priority: 'idle',
      spec: {
        seed: 2026,
        formatId: '16:9',
        orientation: 'landscape',
        landmassOrientation: 'landscape',
        rotationQuarterTurns: 0,
        flipHorizontal: false,
        flipVertical: false,
        targetCellCount: 5000,
      },
    });
    expect(mockEngine.previewCalls).toBe(0);

    // Finish GPU fence so renderer becomes idle, then advance past the idle quiet window.
    mockEngine.gpuDone = true;
    vi.advanceTimersByTime(60);
    expect(host.isRendererBusy()).toBe(false);
    // Quiet window still protects recent camera interaction.
    expect(mockEngine.previewCalls).toBe(0);

    vi.advanceTimersByTime(1600);
    expect(mockEngine.previewCalls).toBe(3);
    expect(posted.some((m) => m.type === 'templatePreviews' && m.requestId === 101)).toBe(true);
  });

  it('serializes overlapping back-to-back buildWorld calls latest-wins and skips superseded builds', async () => {
    vi.useRealTimers();
    const { buildWorld } = await import('../src/worker/world.worker/open-kept-world.js');
    const { beginWorldRequest } = await import('../src/worker/world.worker/world-state.js');
    const makeFakeWorld = (seed: number) =>
      ({
        meta: {
          bounds: { minLon: -10, minLat: -10, maxLon: 10, maxLat: 10 },
          planetRadiusMeters: 6_371_000,
          params: { worldSeed: seed },
        },
        polities: [],
        provinces: [],
        municipalities: [],
        cultures: [],
        architecturalSpheres: [],
        religions: [],
        languages: [],
        namebases: [],
        volcanoes: [],
        ruralSites: [],
        settlements: [],
        rivers: [],
        routes: [],
      }) as unknown as WorldState;

    const startedSeeds: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    mockEngine.generateAsyncImpl = async (opts) => {
      const seed = (opts as { worldSeed: number }).worldSeed;
      startedSeeds.push(seed);
      if (seed === 101) await firstGate;
      return makeFakeWorld(seed);
    };

    const req = (requestId: number, worldSeed: number) => ({
      type: 'generate' as const,
      requestId,
      worldSeed,
      params: { template: 'continents' as const },
    });

    beginWorldRequest(1);
    const p1 = buildWorld(req(1, 101));
    beginWorldRequest(2);
    const p2 = buildWorld(req(2, 202));
    beginWorldRequest(3);
    const p3 = buildWorld(req(3, 303));
    releaseFirst();
    await Promise.all([p1, p2, p3]);

    // Req #2 was superseded while queued and never started; only req #3 emitted `generated`.
    expect(startedSeeds).toEqual([101, 303]);
    const generated = posted.filter((m) => m.type === 'generated');
    expect(generated).toHaveLength(1);
    expect(generated[0]).toMatchObject({ type: 'generated', requestId: 3 });
  });
});

describe('drawing-the-map stall regressions (WorldStudioStore + StudioRendererClient)', () => {
  it('dismisses Drawing the map when terrain is ready even if lazy cities are compiling or a mid-draw resize bumped latestSentSeq', () => {
    const h = createRealClientStoreHarness();

    // World arrives -> renderFirstFrameOfWorld dispatches frameSeq=1.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      summary: makeSummary(),
    });
    expect(h.raw.progress?.current).toBe('first-tiles');
    const firstSeq = h.raw.firstTilesTargetSeq!;
    expect(firstSeq).toBeGreaterThan(0);

    // Mid-draw resize bumps latestSentSeq past firstSeq.
    h.renderer.resizeViewport(1280, 800, 1);
    expect(h.renderer.getLatestSentSeq()).toBeGreaterThan(firstSeq);

    // Stale frameRendered from an older seq (0) must NOT dismiss overlay.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: 0,
      pendingTiles: 16,
      pendingTerrainTiles: 1,
    });
    expect(h.raw.progress?.current).toBe('first-tiles');

    // Settled first frame arrives with pendingTerrainTiles=0 and 16 background cities compiling.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: firstSeq,
      pendingTiles: 16,
      pendingTerrainTiles: 0,
    });

    // Overlay MUST dismiss immediately, while pendingTileCount still tracks the 16 background cities.
    expect(h.raw.progress).toBeNull();
    expect(h.raw.pendingTileCount).toBe(16);
    expect(h.raw.inspectAt).toHaveBeenCalledTimes(1);
  });

  it('ignores stale frameRendered from a previous world before the new world targetSeq settles', () => {
    const h = createRealClientStoreHarness();
    // Advance seq as if previous world dispatched seq=1..3.
    h.renderer.setLayerVisibility('rivers', true);
    h.renderer.renderFrame();

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      summary: makeSummary(),
    });
    const targetSeq = h.raw.firstTilesTargetSeq!;
    expect(targetSeq).toBeGreaterThan(2);

    // Stale reply from old world (seq = targetSeq - 1) must NOT clear Drawing the map.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: targetSeq - 1,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
    expect(h.raw.progress?.current).toBe('first-tiles');

    // Reply for targetSeq clears Drawing the map.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: targetSeq,
      pendingTiles: 0,
      pendingTerrainTiles: 0,
    });
    expect(h.raw.progress).toBeNull();
  });
});
