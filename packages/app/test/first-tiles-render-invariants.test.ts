/**
 * Regression invariants for initial `first-tiles` ("Drawing the map") completion & paint flushing.
 *
 * Prevents:
 * 1. Stalling 10s on "Drawing the map" when `renderScheduler` (`htmlCanvas.requestPaint`) delays
 *    or drops an `onpaint` callback (e.g. background tab, occluded/inert canvas, or missing
 *    `requestPaint` implementation), then dismissing the overlay to a blank canvas.
 * 2. Dismissing the loading overlay on the last visible tile BEFORE WebGL has synchronously drawn
 *    the uploaded tiles (`scheduleTileRender(true)` ignoring `flushNow` in `renderScheduler` mode).
 * 3. Silencing worker tile errors (`msg.type === 'error'` for a tile `requestId`), which leaked
 *    `inFlightVisibleCoords` and caused a 10s timeout stall.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-ver' }));
vi.mock('virtual:tile-cache-version', () => ({ default: 'test-tile-ver' }));
import type { TileCoord } from '@fantasy-maps/core';
import type { CompiledTilePayload } from '@fantasy-maps/tiles';
import { DEFAULT_STAGE_WEIGHTS_MS, startProgress } from '../src/lib/loading-progress.js';
import { worldStudioStoreScheduleTileRender } from '../src/lib/worldStore/world-studio-store-activate-map-feature.js';
import { worldStudioStoreHandleWorkerMessage } from '../src/lib/worldStore/world-studio-store-handle-worker-message.js';
import { worldStudioStorePumpTileQueue, worldStudioStoreRequestTile } from '../src/lib/worldStore/world-studio-store-pump-tile-queue.js';
import { worldStudioStoreFinishFirstTiles, worldStudioStoreStartFirstTiles } from '../src/lib/worldStore/world-studio-store-save-world.js';
import { mapViewportViewSchedulePaint } from '../src/lib/components/MapViewport.view/map-viewport-view-sync-drawable-geometries.js';
import type { MapViewportView } from '../src/lib/components/MapViewport.view/map-viewport-view.svelte.js';
import type { WorldStudioStore } from '../src/lib/worldStore/world-studio-store.js';
import type { WorkerRequest, WorldSummary } from '../src/worker/protocol.js';

function makePayload(coord: TileCoord): CompiledTilePayload {
  return {
    coord,
    terrainField: new Float32Array([10, 500, 15, 1]),
    polygons: {},
    lines: {},
    symbols: {},
  };
}

function makeSummary(): WorldSummary {
  return {
    meta: {
      worldSeed: 2026,
      bounds: { minLon: -20, minLat: 20, maxLon: 20, maxLat: 60 },
      planetRadiusMeters: 6_371_000,
      params: {},
    },
    polities: [],
    provinces: [],
    municipalities: [],
    polityGeo: {},
    territoryGeography: {},
    cultures: [],
    architecturalSpheres: [],
    religions: [],
    languages: [],
    namebaseNames: {},
    hasTectonics: false,
    volcanoes: [],
    volcanoSacredReligionIds: {},
    naturalLandmarks: [],
    lakeNames: {},
    lakeOutlines: {},
    ruralSites: [],
    settlements: [],
    riverCount: 1,
    routeCount: 1,
    glyphAtlas: { width: 1, height: 1, alphaTexels: new Uint8Array(1), glyphs: {}, baseFontSize: 24, buffer: 3 },
  } as unknown as WorldSummary;
}

function createHarness(visibleCoords: TileCoord[], opts: { withRenderScheduler?: boolean } = {}) {
  const posted: WorkerRequest[] = [];
  const uploadedCoords: string[] = [];
  const pendingCoords = new Set<string>();
  const renderedTileCounts: number[] = [];
  let renderSchedulerCalls = 0;
  let clearTilesCalled = 0;

  const renderer = {
    camera: {
      centerLon: 0,
      centerLat: 40,
      zoom: 2.2,
      fitBoundsInInsets: vi.fn(),
      visibleTiles: () => visibleCoords,
    },
    clearTiles: () => {
      clearTilesCalled++;
      uploadedCoords.length = 0;
      pendingCoords.clear();
    },
    setPlanetRadiusMeters: vi.fn(),
    uploadGlyphAtlas: vi.fn(),
    cancelTile: (c: TileCoord) => {
      pendingCoords.delete(`${c.z}/${c.x}/${c.y}`);
    },
    purgeStaleTiles: vi.fn(),
    hasFreshTile: (c: TileCoord) => uploadedCoords.includes(`${c.z}/${c.x}/${c.y}`),
    uploadTile: (payload: CompiledTilePayload) => {
      const k = `${payload.coord.z}/${payload.coord.x}/${payload.coord.y}`;
      pendingCoords.delete(k);
      uploadedCoords.push(k);
    },
    renderFrame: () => {
      renderedTileCounts.push(uploadedCoords.length);
      for (const c of visibleCoords) {
        const k = `${c.z}/${c.x}/${c.y}`;
        if (!uploadedCoords.includes(k) && !pendingCoords.has(k)) {
          pendingCoords.add(k);
          (store.requestTile as (coord: TileCoord) => void)(c);
        }
      }
    },
  };

  const store: Record<string, unknown> = {
    constructor: { FIRST_TILES_TIMEOUT_MS: 10_000, MAX_CONCURRENT_TILE_REQUESTS: 8 },
    workerReadyMarked: true,
    activePipelineRequestId: 1,
    incompleteRequestId: null,
    nextRequestId: 2,
    tileEpoch: 2,
    worldSeq: 0,
    isGenerating: true,
    summary: null,
    renderer,
    centerLon: 0,
    centerLat: 40,
    zoom: 2.2,
    rotationQuarterTurns: 0,
    orientation: 'landscape',
    worldTone: 'high-fantasy',
    builtSettings: null,
    frameNextWorldAfresh: false,
    pendingInitialCamera: null,
    pendingHitCoords: null,
    cursorLon: 0,
    cursorLat: 40,
    renderedFingerprint: null,
    hasStalePlaceholderTiles: false,
    overviewTileKeys: new Set<string>(),
    tileRequestQueue: [] as TileCoord[],
    queuedTileKeys: new Set<string>(),
    inFlightVisibleCoords: new Map<string, TileCoord>(),
    inFlightTileRequestIds: new Map<number, string>(),
    inFlightTiles: 0,
    pendingTileCount: 0,
    inFlightPrefetchKeys: new Set<string>(),
    prefetchQueue: [] as TileCoord[],
    queuedPrefetchKeys: new Set<string>(),
    prefetchTimer: null,
    prewarmedSettlementIds: new Set<number>(),
    tileRenderRafId: null,
    firstTilesTimer: null,
    awaitingFirstPaint: false,
    targetCellCount: 32_000,
    progress: startProgress(1, 'generate', DEFAULT_STAGE_WEIGHTS_MS, 0, false),
    renderScheduler: opts.withRenderScheduler
      ? () => {
          // Simulates `htmlCanvas.requestPaint()` when `onpaint` never fires (background/occluded tab).
          renderSchedulerCalls++;
        }
      : null,
    pipelineRouting: () => ({ activeRequestId: 1, incompleteRequestId: null }),
    post: (req: WorkerRequest) => posted.push(req),
    resolveWorkerStarted: vi.fn(),
    updateOverviewTiles: vi.fn(),
    syncRendererTransportLayers: vi.fn(),
    computeVisibleInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    syncCameraFromRenderer: () => {
      store.centerLon = renderer.camera.centerLon;
      store.centerLat = renderer.camera.centerLat;
      store.zoom = renderer.camera.zoom;
    },
    inspectAt: vi.fn(),
    ensureReligionsOverlayLoaded: vi.fn(),
    ensureLanguagesOverlayLoaded: vi.fn(),
    ensureCulturesOverlayLoaded: vi.fn(),
    ensureProvincesOverlayLoaded: vi.fn(),
    ensureMunicipalitiesOverlayLoaded: vi.fn(),
    ensureLandUseOverlayLoaded: vi.fn(),
    ensureVisibleCityA11y: vi.fn(),
    saveCamera: vi.fn(),
    cancelPendingPrefetch: vi.fn(),
    scheduleIdlePrefetch: vi.fn(),
    pumpPrefetchQueue: vi.fn(),
    resetTileQueues: () => {
      (store.tileRequestQueue as TileCoord[]).length = 0;
      (store.queuedTileKeys as Set<string>).clear();
      (store.inFlightVisibleCoords as Map<string, TileCoord>).clear();
      (store.inFlightTileRequestIds as Map<number, string>).clear();
      store.inFlightTiles = 0;
      store.pendingTileCount = 0;
    },
    clearFirstTilesTimer: () => {
      if (store.firstTilesTimer !== null) {
        clearTimeout(store.firstTilesTimer as ReturnType<typeof setTimeout>);
        store.firstTilesTimer = null;
      }
    },
    requestRender: () => {
      if (store.renderScheduler) (store.renderScheduler as () => void)();
      else renderer.renderFrame();
    },
    requestTile: (coord: TileCoord) => worldStudioStoreRequestTile(store as unknown as WorldStudioStore, coord),
    pumpTileQueue: () => worldStudioStorePumpTileQueue(store as unknown as WorldStudioStore),
    scheduleTileRender: (flushNow = false) =>
      worldStudioStoreScheduleTileRender(store as unknown as WorldStudioStore, flushNow),
    startFirstTiles: () => worldStudioStoreStartFirstTiles(store as unknown as WorldStudioStore),
    finishFirstTiles: (timedOut: boolean) =>
      worldStudioStoreFinishFirstTiles(store as unknown as WorldStudioStore, timedOut),
    maybeFinishFirstTiles: () => {
      if (store.firstTilesTimer === null || store.awaitingFirstPaint) return;
      if ((store.tileRequestQueue as TileCoord[]).length === 0 && (store.inFlightTiles as number) === 0) {
        (store.finishFirstTiles as (t: boolean) => void)(false);
      }
    },
  };

  return {
    store: store as unknown as WorldStudioStore,
    posted,
    renderedTileCounts,
    getRenderSchedulerCalls: () => renderSchedulerCalls,
    getClearTilesCalled: () => clearTilesCalled,
  };
}

describe('first-tiles paint & stall regression invariants', () => {
  it('requests visible tiles immediately and paints them synchronously before dismissing LoadingOverlay even if htmlCanvas.requestPaint never fires onpaint', () => {
    const coords: TileCoord[] = [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
    ];
    const h = createHarness(coords, { withRenderScheduler: true });

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      complete: true,
      summary: makeSummary(),
    });

    // Visible tiles MUST be dispatched immediately without waiting for async `onpaint`.
    const tileReqs = h.posted.filter((r) => r.type === 'requestTile');
    expect(tileReqs.length).toBe(2);
    expect(h.store.progress?.current).toBe('first-tiles');

    // Deliver both tiles while `onpaint` STILL never fires.
    for (const req of tileReqs) {
      if (req.type !== 'requestTile') continue;
      worldStudioStoreHandleWorkerMessage(h.store, {
        type: 'tile',
        requestId: req.requestId,
        epoch: req.epoch,
        payload: makePayload(req.coord),
        priority: 'visible',
        fromCache: false,
      });
    }

    // LoadingOverlay MUST finish immediately (never stall 10s), AND WebGL MUST have painted all 2 tiles!
    expect(h.store.progress).toBeNull();
    expect(h.renderedTileCounts[h.renderedTileCounts.length - 1]).toBe(2);
    expect(h.getRenderSchedulerCalls()).toBeGreaterThan(0);
    expect(h.posted.some((r) => r.type === 'firstTilesReady')).toBe(true);
  });

  it('recovers cleanly when a single visible tile errors instead of hanging 10s in Drawing the map', () => {
    const coords: TileCoord[] = [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
    ];
    const h = createHarness(coords, { withRenderScheduler: false });

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      complete: true,
      summary: makeSummary(),
    });

    const tileReqs = h.posted.filter((r) => r.type === 'requestTile');
    expect(tileReqs.length).toBe(2);
    const [req0, req1] = tileReqs;
    if (req0?.type !== 'requestTile' || req1?.type !== 'requestTile') throw new Error('expected tile requests');

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'tile',
      requestId: req0.requestId,
      epoch: req0.epoch,
      payload: makePayload(req0.coord),
      priority: 'visible',
      fromCache: false,
    });
    // Second tile errors in worker (uses tile requestId, NOT pipeline requestId).
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'error',
      requestId: req1.requestId,
      message: 'simulated tile failure',
    });

    expect(h.store.inFlightTiles).toBe(0);
    expect(h.store.progress).toBeNull();
    expect(h.renderedTileCounts[h.renderedTileCounts.length - 1]).toBe(1);
  });

  it('mapViewportViewSchedulePaint calls notifyPaintRendered when htmlInCanvas falls back to direct renderFrame', () => {
    const renderFrame = vi.fn();
    const notifyPaintRendered = vi.fn();
    const fakeView = {
      htmlInCanvas: true,
      canvasEl: {}, // `content` supported on prototype, but `requestPaint` absent
      props: {
        store: {
          getRenderer: () => ({ renderFrame }),
          notifyPaintRendered,
        },
      },
    } as unknown as MapViewportView;

    mapViewportViewSchedulePaint(fakeView);
    expect(renderFrame).toHaveBeenCalledTimes(1);
    expect(notifyPaintRendered).toHaveBeenCalledTimes(1);
  });

  it('never deadlocks first-tiles when ResizeObserver or onpaint renders at a restored camera while isGenerating is true', () => {
    // Reproduces the exact repeated-reload blank-screen bug:
    // 1. Saved `view.camera` sets renderer camera to (z4.2) in `attachCanvas` while `isGenerating === true`.
    // 2. A pre-`generated` `renderFrame()` (ResizeObserver / htmlInCanvas onpaint / $effect) fires.
    // 3. `generated` arrives with the identical restored camera and calls `renderFrame()` + `startFirstTiles()`.
    // Every visible tile MUST be dispatched to the worker (never stranded in `queuedTileKeys`).
    const coords: TileCoord[] = [
      { z: 4, x: 7, y: 5 },
      { z: 4, x: 8, y: 5 },
      { z: 4, x: 7, y: 6 },
      { z: 4, x: 8, y: 6 },
    ];
    const h = createHarness(coords, { withRenderScheduler: true });
    h.store.renderer!.camera.zoom = 4.208;
    h.store.zoom = 4.208;
    h.store.pendingInitialCamera = { lon: -6.7, lat: 40.54, zoom: 4.208 };

    // Pre-`generated` render while `isGenerating === true` and `summary === null`
    h.store.renderer!.renderFrame();
    expect(h.store.pendingTileCount).toBe(0);
    expect(h.store.tileRequestQueue.length).toBe(0);

    // Now `generated` arrives at the exact same restored camera
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      complete: true,
      summary: makeSummary(),
    });

    const tileReqs = h.posted.filter((r) => r.type === 'requestTile');
    expect(tileReqs.length).toBe(4);
    expect(h.store.inFlightTiles).toBe(4);
    expect(h.store.tileRequestQueue.length).toBe(0);

    for (const req of tileReqs) {
      if (req.type !== 'requestTile') continue;
      worldStudioStoreHandleWorkerMessage(h.store, {
        type: 'tile',
        requestId: req.requestId,
        epoch: req.epoch,
        payload: makePayload(req.coord),
        priority: 'visible',
        fromCache: true,
      });
    }

    expect(h.store.progress).toBeNull();
    expect(h.store.pendingTileCount).toBe(0);
    expect(h.renderedTileCounts[h.renderedTileCounts.length - 1]).toBe(4);
  });
});
