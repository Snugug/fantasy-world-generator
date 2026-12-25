/**
 * Regression invariants for pure-Rust `StudioRendererClient` + `first-tiles` ("Drawing the map")
 * completion, visible-symbol snapshots, RGBA framebuffer captures, and dual-mode canvas sizing.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('virtual:world-cache-version', () => ({ default: 'test-world-ver' }));
vi.mock('virtual:tile-cache-version', () => ({ default: 'test-tile-ver' }));

import { DEFAULT_TRANSPORT_TECH } from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import { ViewportCamera } from '../src/lib/renderer/camera.js';
import { DRAWN_SYMBOL_STRIDE, STUDIO_LAYER_INDEX } from '../src/lib/renderer/layer-mask.js';
import type { StudioRendererClient } from '../src/lib/renderer/studio-renderer-client.js';
import { DEFAULT_STAGE_WEIGHTS_MS, startProgress } from '../src/lib/loading-progress.js';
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
import {
  mapViewportViewApplyCanvasSize,
  mapViewportViewSchedulePaint,
} from '../src/lib/components/MapViewport.view/map-viewport-view-sync-drawable-geometries.js';
import type { MapViewportView } from '../src/lib/components/MapViewport.view/map-viewport-view.svelte.js';
import type { WorkerRequest, WorkerResponse, WorldSummary } from '../src/worker/protocol.js';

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

function createBaseStoreState(
  fakeRenderer: StudioRendererClient,
  renderScheduler: (() => void) | null,
) {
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
    worldTone: 'grounded',
    activeStyle: structuredClone(CLEAN_ATLAS_STYLE),
    frameNextWorldAfresh: false,
    pendingInitialCamera: null as { lon: number; lat: number; zoom: number } | null,
    pendingHitCoords: null,
    hitTestInFlight: false,
    minValidHitRequestId: 0,
    cursorLon: 0,
    cursorLat: 0,
    centerLon: 0,
    centerLat: 0,
    zoom: 4,
    viewportWidth: 800,
    viewportHeight: 600,
    pendingTileCount: 0,
    visibleSymbolsVersion: 0,
    awaitingFirstPaint: false,
    hoverAfterFirstTiles: null as { lon: number; lat: number } | null,
    firstTilesTimer: null as ReturnType<typeof setTimeout> | null,
    targetCellCount: 5000,
    prewarmedSettlementIds: new Set<number>(),
    cityA11yCache: new Map(),
    cityA11yInFlight: new Set<number>(),
    pendingCaptures: new Map(),
    renderedFingerprint: null as string | null,
    renderer: fakeRenderer,
    renderScheduler,
    nextRequestId: 10,
    constructor: { FIRST_TILES_TIMEOUT_MS: 10_000 },
  };
}

function createStoreHarness(opts: { withRenderScheduler?: boolean } = {}) {
  const posted: WorkerRequest[] = [];
  const renderedFrames: number[] = [];
  const updatedSnapshots: Float32Array[] = [];
  let renderSchedulerCalls = 0;

  const camera = new ViewportCamera({ centerLon: 0, centerLat: 0, zoom: 4, widthPx: 800, heightPx: 600 });
  const fakeRenderer = {
    camera,
    setPlanetRadiusMeters: vi.fn(),
    setLayerVisibility: vi.fn(),
    updateVisibleSymbols: vi.fn((snap: Float32Array) => updatedSnapshots.push(snap)),
    renderFrame: vi.fn(() => renderedFrames.push(renderedFrames.length + 1)),
    renderFirstFrameOfWorld: vi.fn(() => renderedFrames.push(renderedFrames.length + 1)),
  } as unknown as StudioRendererClient;

  const base = createBaseStoreState(
    fakeRenderer,
    opts.withRenderScheduler ? () => { renderSchedulerCalls++; } : null,
  );
  const store = {
    ...base,
    pipelineRouting: () => ({ activeRequestId: store.activePipelineRequestId, isGenerating: store.isGenerating }),
    syncRendererTransportLayers: vi.fn(),
    computeVisibleInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    syncCameraFromRenderer: () => {
      store.centerLon = camera.centerLon;
      store.centerLat = camera.centerLat;
      store.zoom = camera.zoom;
    },
    inspectAt: vi.fn(),
    ensureVisibleCityA11y: vi.fn(),
    saveCamera: vi.fn(),
    post: (req: WorkerRequest) => posted.push(req),
    clearFirstTilesTimer: () => worldStudioStoreClearFirstTilesTimer(store as unknown as WorldStudioStore),
    startFirstTiles: () => worldStudioStoreStartFirstTiles(store as unknown as WorldStudioStore),
    finishFirstTiles: (timedOut: boolean) => worldStudioStoreFinishFirstTiles(store as unknown as WorldStudioStore, timedOut),
    notifyPaintRendered: () => worldStudioStoreNotifyPaintRendered(store as unknown as WorldStudioStore),
    maybeFinishFirstTiles: () => {
      if (store.firstTilesTimer === null || store.awaitingFirstPaint) return;
      if (store.pendingTileCount === 0) store.finishFirstTiles(false);
    },
  };

  return {
    store: store as unknown as WorldStudioStore,
    raw: store,
    posted,
    renderedFrames,
    updatedSnapshots,
    getRenderSchedulerCalls: () => renderSchedulerCalls,
  };
}

describe('first-tiles pure-Rust frameRendered invariants', () => {
  it('dispatches initial renderFrame immediately and dismisses LoadingOverlay on first settled frameRendered even if onpaint never fires', () => {
    const h = createStoreHarness({ withRenderScheduler: true });

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'generated',
      requestId: 1,
      mode: 'generate',
      summary: makeSummary(),
    });

    expect(h.renderedFrames.length).toBe(1);
    expect(h.raw.pendingTileCount).toBe(1);
    expect(h.raw.progress?.current).toBe('first-tiles');
    // Nothing else is asked of the worker ahead of the map: what lies under the cursor waits.
    expect(h.raw.inspectAt).not.toHaveBeenCalled();

    // Intermediate frameRendered with pending tiles keeps loading overlay open.
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: 1,
      pendingTiles: 2,
    });
    expect(h.raw.pendingTileCount).toBe(2);
    expect(h.raw.progress).not.toBeNull();
    expect(h.raw.inspectAt).not.toHaveBeenCalled();

    // Settled frameRendered with visibleSymbols updates snapshot and dismisses overlay immediately.
    const snap = new Float32Array(DRAWN_SYMBOL_STRIDE);
    snap[0] = 100;
    snap[1] = 200;
    snap[2] = 180;
    snap[3] = 220;
    snap[6] = 1.5;
    snap[7] = 2.5;
    snap[9] = STUDIO_LAYER_INDEX.get('city-labels')!;
    snap[11] = 0;

    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'frameRendered',
      frameSeq: 1,
      pendingTiles: 0,
      visibleSymbols: snap,
    });

    expect(h.raw.pendingTileCount).toBe(0);
    expect(h.raw.progress).toBeNull();
    expect(h.raw.inspectAt).toHaveBeenCalledTimes(1);
    expect(h.updatedSnapshots).toEqual([snap]);
    expect(h.raw.visibleSymbolsVersion).toBe(1);
    expect(h.getRenderSchedulerCalls()).toBeGreaterThan(0);
  });

  it('resolves pending captureRgba promises when capturedRgba arrives and rejects them on error', async () => {
    const h = createStoreHarness();
    const rgba = new Uint8Array([10, 20, 30, 255]);
    const p1 = new Promise<{ width: number; height: number; rgba: Uint8Array }>((resolve, reject) => {
      h.raw.pendingCaptures.set(42, { resolve, reject });
    });
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'capturedRgba',
      requestId: 42,
      width: 1,
      height: 1,
      rgba,
    });
    await expect(p1).resolves.toEqual({ width: 1, height: 1, rgba });

    const p2 = new Promise<{ width: number; height: number; rgba: Uint8Array }>((resolve, reject) => {
      h.raw.pendingCaptures.set(43, { resolve, reject });
    });
    worldStudioStoreHandleWorkerMessage(h.store, {
      type: 'error',
      requestId: 43,
      message: 'WebGL context unavailable',
    });
    await expect(p2).rejects.toThrow('WebGL context unavailable');
  });

  it('mapViewportViewSchedulePaint calls notifyPaintRendered when htmlInCanvas falls back to direct renderFrame', () => {
    const renderFrame = vi.fn();
    const notifyPaintRendered = vi.fn();
    const fakeView = {
      htmlInCanvas: true,
      canvasEl: {},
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

  it('never mutates .width/.height on a transferred OffscreenCanvas during resize', () => {
    const resizeViewport = vi.fn();
    const renderFrame = vi.fn();
    const syncCameraFromRenderer = vi.fn();
    const schedulePaint = vi.fn();

    let widthMutated = false;
    let heightMutated = false;
    const transferredCanvas = {
      get width() { return 800; },
      set width(_v: number) { widthMutated = true; throw new Error('InvalidStateError'); },
      get height() { return 600; },
      set height(_v: number) { heightMutated = true; throw new Error('InvalidStateError'); },
    } as unknown as HTMLCanvasElement;

    const fakeView = {
      htmlInCanvas: false,
      canvasAttached: true,
      canvasEl: transferredCanvas,
      renderCanvasEl: undefined,
      schedulePaint,
      props: {
        store: {
          getRenderer: () => ({ resizeViewport, renderFrame }),
          syncCameraFromRenderer,
        },
      },
    } as unknown as MapViewportView;

    expect(() => mapViewportViewApplyCanvasSize(fakeView, 1200, 800, 2400, 1600, true)).not.toThrow();
    expect(widthMutated).toBe(false);
    expect(heightMutated).toBe(false);
    expect(resizeViewport).toHaveBeenCalledWith(1200, 800, 2);
    expect(syncCameraFromRenderer).toHaveBeenCalledTimes(1);
    expect(renderFrame).toHaveBeenCalledTimes(1);
  });
});
