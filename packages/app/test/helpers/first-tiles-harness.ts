// The store, renderer and worker stand-ins the first-tiles invariants drive
// (`first-tiles-render-invariants.test.ts`).
import { vi } from 'vitest';
import type { TileCoord } from '@fantasy-maps/core';
import type { CompiledTilePayload } from '@fantasy-maps/tiles';
import { DEFAULT_STAGE_WEIGHTS_MS, startProgress } from '../../src/lib/loading-progress.js';
import { worldStudioStoreScheduleTileRender } from '../../src/lib/worldStore/world-studio-store-activate-map-feature.js';
import { worldStudioStorePumpTileQueue, worldStudioStoreRequestTile } from '../../src/lib/worldStore/world-studio-store-pump-tile-queue.js';
import { worldStudioStoreFinishFirstTiles, worldStudioStoreStartFirstTiles } from '../../src/lib/worldStore/world-studio-store-save-world.js';
import type { WorldStudioStore } from '../../src/lib/worldStore/world-studio-store.js';
import type { WorkerRequest, WorldSummary } from '../../src/worker/protocol.js';

export function makePayload(coord: TileCoord): CompiledTilePayload {
  return {
    coord,
    terrainField: new Float32Array([10, 500, 15, 1]),
    polygons: {},
    lines: {},
    symbols: {},
  };
}

export function makeSummary(): WorldSummary {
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

/** What the stand-ins saw: requests posted, tiles uploaded and pending, frames drawn. */
interface HarnessLog {
  posted: WorkerRequest[];
  uploadedCoords: string[];
  pendingCoords: Set<string>;
  renderedTileCounts: number[];
  renderSchedulerCalls: number;
  clearTilesCalled: number;
}

const keyOf = (c: TileCoord): string => `${c.z}/${c.x}/${c.y}`;

/** A renderer whose camera sees `visibleCoords` and whose every frame asks for the tiles it lacks. */
function fakeRenderer(visibleCoords: TileCoord[], log: HarnessLog, requestTile: (c: TileCoord) => void) {
  return {
    camera: {
      centerLon: 0,
      centerLat: 40,
      zoom: 2.2,
      fitBoundsInInsets: vi.fn(),
      visibleTiles: () => visibleCoords,
    },
    clearTiles: () => {
      log.clearTilesCalled++;
      log.uploadedCoords.length = 0;
      log.pendingCoords.clear();
    },
    setPlanetRadiusMeters: vi.fn(),
    uploadGlyphAtlas: vi.fn(),
    cancelTile: (c: TileCoord) => {
      log.pendingCoords.delete(keyOf(c));
    },
    purgeStaleTiles: vi.fn(),
    hasFreshTile: (c: TileCoord) => log.uploadedCoords.includes(keyOf(c)),
    uploadTile: (payload: CompiledTilePayload) => {
      log.pendingCoords.delete(keyOf(payload.coord));
      log.uploadedCoords.push(keyOf(payload.coord));
    },
    renderFrame: () => {
      log.renderedTileCounts.push(log.uploadedCoords.length);
      for (const c of visibleCoords) {
        if (!log.uploadedCoords.includes(keyOf(c)) && !log.pendingCoords.has(keyOf(c))) {
          log.pendingCoords.add(keyOf(c));
          requestTile(c);
        }
      }
    },
  };
}

type FakeRenderer = ReturnType<typeof fakeRenderer>;

/** The store's state as a `generate` run waiting on request 1 has it. */
function storeState(renderer: FakeRenderer, log: HarnessLog, withRenderScheduler: boolean): Record<string, unknown> {
  return {
    constructor: { FIRST_TILES_TIMEOUT_MS: 10_000, MAX_CONCURRENT_TILE_REQUESTS: 8 },
    workerReadyMarked: true,
    activePipelineRequestId: 1,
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
    renderScheduler: withRenderScheduler
      ? () => {
          // Simulates `htmlCanvas.requestPaint()` when `onpaint` never fires (background/occluded tab).
          log.renderSchedulerCalls++;
        }
      : null,
  };
}

/** Store methods the handler calls that do nothing these invariants look at. */
function storeStubs(store: Record<string, unknown>, renderer: FakeRenderer): Record<string, unknown> {
  return {
    pipelineRouting: () => ({ activeRequestId: 1, isGenerating: true }),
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
  };
}

/** The store's own tile-queue and first-tiles methods, run on the stand-in store. */
function storeTileMethods(store: Record<string, unknown>, renderer: FakeRenderer): Record<string, unknown> {
  const self = store as unknown as WorldStudioStore;
  return {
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
    requestTile: (coord: TileCoord) => worldStudioStoreRequestTile(self, coord),
    pumpTileQueue: () => worldStudioStorePumpTileQueue(self),
    scheduleTileRender: (flushNow = false) => worldStudioStoreScheduleTileRender(self, flushNow),
    startFirstTiles: () => worldStudioStoreStartFirstTiles(self),
    finishFirstTiles: (timedOut: boolean) => worldStudioStoreFinishFirstTiles(self, timedOut),
    maybeFinishFirstTiles: () => {
      if (store.firstTilesTimer === null || store.awaitingFirstPaint) return;
      if ((store.tileRequestQueue as TileCoord[]).length === 0 && (store.inFlightTiles as number) === 0) {
        (store.finishFirstTiles as (t: boolean) => void)(false);
      }
    },
  };
}

export function createHarness(visibleCoords: TileCoord[], opts: { withRenderScheduler?: boolean } = {}) {
  const log: HarnessLog = {
    posted: [],
    uploadedCoords: [],
    pendingCoords: new Set<string>(),
    renderedTileCounts: [],
    renderSchedulerCalls: 0,
    clearTilesCalled: 0,
  };
  const store: Record<string, unknown> = {};
  const renderer = fakeRenderer(visibleCoords, log, (c) => (store.requestTile as (coord: TileCoord) => void)(c));
  Object.assign(
    store,
    storeState(renderer, log, opts.withRenderScheduler === true),
    storeStubs(store, renderer),
    storeTileMethods(store, renderer),
    { post: (req: WorkerRequest) => log.posted.push(req) },
  );
  return {
    store: store as unknown as WorldStudioStore,
    posted: log.posted,
    renderedTileCounts: log.renderedTileCounts,
    getRenderSchedulerCalls: () => log.renderSchedulerCalls,
    getClearTilesCalled: () => log.clearTilesCalled,
  };
}
