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
import { worldStudioStoreHandleWorkerMessage } from '../src/lib/worldStore/world-studio-store-handle-worker-message.js';
import { mapViewportViewSchedulePaint } from '../src/lib/components/MapViewport.view/map-viewport-view-sync-drawable-geometries.js';
import type { MapViewportView } from '../src/lib/components/MapViewport.view/map-viewport-view.svelte.js';
import { createHarness, makePayload, makeSummary } from './helpers/first-tiles-harness.js';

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
