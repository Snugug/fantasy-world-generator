// `worldStudioStoreHandleWorkerMessage`.
import type { WorkerResponse } from '../../worker/protocol.js';
import { applyProgress, failProgress, markMadeBefore } from '../loading-progress.js';
import { STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import { markLoad, measureLoad } from '../perf-marks.js';
import { renderedWorldFingerprint } from '../persistence/camera-restore.js';
import { worldSettingsOf } from '../persistence/studio-session.svelte.js';
import { routePipelineReply } from '../pipeline-replies.js';
import { generatedAction, incompleteAfter } from '../staged-world.js';
import { tileCoordKey } from '../tile-scheduler.js';
import type { WorldStudioStore } from './world-studio-store.js';
import { clampLat } from '@fantasy-maps/core';

/** `WorldStudioStore.handleWorkerMessage`. */
export function worldStudioStoreHandleWorkerMessage(self: WorldStudioStore, msg: WorkerResponse): void {
  if (!self.workerReadyMarked) {
    // First reply of any kind: the worker module has loaded and is running.
    self.workerReadyMarked = true;
    markLoad('worker-ready');
    self.resolveWorkerStarted();
  }
  if (msg.type === 'progress') {
    // Stages of finishing a world already shown are not part of the loading overlay's run.
    if (msg.requestId === self.incompleteRequestId) {
      if (msg.stage === 'transport-networks') markLoad(`stage:${msg.stage}:${msg.phase}`);
      return;
    }
    markLoad(`stage:${msg.stage}:${msg.phase}`);
    if (msg.phase === 'end') {
      measureLoad(`stage:${msg.stage}`, `stage:${msg.stage}:start`, `stage:${msg.stage}:end`);
    }
    if (self.progress && msg.requestId === self.activePipelineRequestId) {
      self.progress = applyProgress(self.progress, msg, performance.now());
    }
    return;
  }

  if (msg.type === 'error') {
    const failedTileKey = self.inFlightTileRequestIds.get(msg.requestId);
    if (failedTileKey !== undefined) {
      self.inFlightTileRequestIds.delete(msg.requestId);
      const coord = self.inFlightVisibleCoords.get(failedTileKey);
      self.inFlightVisibleCoords.delete(failedTileKey);
      self.inFlightTiles = self.inFlightVisibleCoords.size;
      self.pumpTileQueue();
      self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
      if (self.tileRequestQueue.length === 0 && self.inFlightTiles === 0) {
        self.scheduleTileRender(self.firstTilesTimer !== null);
        self.maybeFinishFirstTiles();
      }
      // Clear pending marker AFTER finishing first-tiles so a failing tile cannot loop infinitely
      // during initial paint, while still allowing retry on subsequent camera movement.
      if (coord) self.renderer?.cancelTile(coord);
      return;
    }
    const route = routePipelineReply(msg, self.pipelineRouting());
    if (route === 'ignore') return;
    if (self.progress && msg.requestId === self.activePipelineRequestId) {
      self.clearFirstTilesTimer();
      self.progress = failProgress(self.progress, msg.message);
    }
    self.isGenerating = false;
    // Finishing the world shown failed: it stays as shown, and the studio is free again.
    if (route === 'failIncomplete') {
      self.incompleteRequestId = null;
      self.heldRequest = null;
    }
    self.hitTestInFlight = false;
    self.resetTileQueues();
    self.cityA11yInFlight.clear();
    self.errorMessage = msg.message;
    self.maybeFinishFirstTiles();
    return;
  }

  if (msg.type === 'madeBefore') {
    if (self.progress) self.progress = markMadeBefore(self.progress, msg.requestId, performance.now());
    return;
  }

  if (msg.type === 'cacheMiss') {
    if (msg.requestId === self.activePipelineRequestId) self.replayRecipe();
    return;
  }

  if (msg.type === 'generated') {
    if (routePipelineReply(msg, self.pipelineRouting()) === 'ignore') return;
    if (!self.renderer) {
      // Before the canvas exists only the newest reply matters: a finished world replaces the unfinished one.
      self.generatedBeforeCanvas = msg;
      return;
    }
    const staged = { activeRequestId: self.activePipelineRequestId, incompleteRequestId: self.incompleteRequestId };
    const action = generatedAction(msg, staged);
    if (action === 'ignore') return;
    self.incompleteRequestId = incompleteAfter(msg, action, staged);
    if (action === 'finish') {
      self.finishShownWorld(msg.summary);
      return;
    }
    markLoad('generated');
    self.worldSeq++;
    const prevBounds = self.summary ? { ...self.summary.meta.bounds } : null;
    self.isGenerating = false;
    self.summary = msg.summary;
    self.updateOverviewTiles(msg.summary.meta.bounds);
    self.hasStalePlaceholderTiles = false;

    // The world's own rotation, unless a rotation not yet applied is waiting.
    if (self.builtSettings?.rotationQuarterTurns === self.rotationQuarterTurns) {
      if (msg.summary.meta.params.rotationQuarterTurns !== undefined) {
        self.rotationQuarterTurns = msg.summary.meta.params.rotationQuarterTurns;
      }
      if (msg.summary.meta.params.orientation !== undefined) {
        self.orientation = msg.summary.meta.params.orientation;
      }
    }
    if (
      self.builtSettings?.worldTone === self.worldTone &&
      msg.summary.meta.params.worldTone !== undefined
    ) {
      self.worldTone = msg.summary.meta.params.worldTone;
    }

    if (self.renderer) {
      self.syncRendererTransportLayers();
      self.resetTileQueues();
      self.renderer.clearTiles();
      self.renderer.setPlanetRadiusMeters(msg.summary.meta.planetRadiusMeters);
      self.renderer.uploadGlyphAtlas(msg.summary.glyphAtlas);

      const isNonDestructiveReframe =
        (msg.mode === 'rescale' || msg.mode === 'recomputeClimate') &&
        prevBounds !== null &&
        !self.frameNextWorldAfresh;
      self.frameNextWorldAfresh = false;

      if (isNonDestructiveReframe && prevBounds) {
        self.remapCameraAcrossBounds(prevBounds, msg.summary.meta.bounds);
      } else if (self.pendingInitialCamera) {
        const cam = self.pendingInitialCamera;
        self.pendingInitialCamera = null;
        self.renderer.camera.centerLon = cam.lon;
        self.renderer.camera.centerLat = clampLat(cam.lat);
        self.renderer.camera.zoom = cam.zoom;
      } else {
        self.renderer.camera.fitBoundsInInsets(
          msg.summary.meta.bounds,
          self.computeVisibleInsets(),
        );
      }
      self.syncCameraFromRenderer();
    }

    const hoverTarget = self.pendingHitCoords ?? {
      lon: self.centerLon,
      lat: self.centerLat,
    };
    self.pendingHitCoords = null;
    self.cursorLon = hoverTarget.lon;
    self.cursorLat = hoverTarget.lat;
    self.inspectAt(hoverTarget.lon, hoverTarget.lat);

    if (self.renderer) {
      self.ensureReligionsOverlayLoaded();
      self.ensureLanguagesOverlayLoaded();
      self.ensureCulturesOverlayLoaded();
      self.ensureProvincesOverlayLoaded();
      self.ensureMunicipalitiesOverlayLoaded();
      self.ensureLandUseOverlayLoaded();
      self.ensureVisibleCityA11y();
      // Discover and dispatch visible tiles synchronously instead of gating on async `onpaint`
      // (which can stall 10s if hidden/occluded/dropped in HTML-in-Canvas mode).
      self.awaitingFirstPaint = false;
      self.renderer.renderFrame(performance.now());
      if (self.renderScheduler) {
        self.renderScheduler();
      }
    }
    self.renderedFingerprint = renderedWorldFingerprint(msg.summary.meta, self.builtSettings ?? worldSettingsOf(self));
    self.saveCamera();
    self.startFirstTiles();
    return;
  }

  if (msg.type === 'tile') {
    self.inFlightTileRequestIds.delete(msg.requestId);
    if (msg.epoch < self.tileEpoch) return;
    const key = tileCoordKey(msg.payload.coord);
    const wasVisible = self.inFlightVisibleCoords.delete(key);
    self.inFlightPrefetchKeys.delete(key);
    self.inFlightTiles = self.inFlightVisibleCoords.size;

    const pinned = self.overviewTileKeys.has(key);
    // Dispatch the next queued tile to the worker BEFORE uploading to WebGL so CPU tiling overlaps GPU upload.
    self.pumpTileQueue();
    self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
    const allVisibleSettled = self.tileRequestQueue.length === 0 && self.inFlightTiles === 0;
    if (self.renderer) {
      self.renderer.uploadTile(msg.payload, { pinned });
      if (msg.priority !== 'prefetch' || wasVisible) {
        const hiddenBehindFullModal =
          self.firstTilesTimer !== null && self.progress?.mode === 'generate' && !allVisibleSettled;
        if (!hiddenBehindFullModal) {
          self.scheduleTileRender(allVisibleSettled && self.firstTilesTimer !== null);
        }
      }
    }
    if (allVisibleSettled) {
      if (self.hasStalePlaceholderTiles && self.renderer) {
        self.hasStalePlaceholderTiles = false;
        self.renderer.purgeStaleTiles();
      }
      self.maybeFinishFirstTiles();
      if (self.prefetchQueue.length > 0) {
        self.pumpPrefetchQueue();
      } else {
        self.scheduleIdlePrefetch();
      }
    }
    return;
  }

  if (msg.type === 'tilePolygonPatch') {
    if (msg.epoch < self.tileEpoch) return;
    if (self.renderer?.patchTilePolygon(msg.coord, msg.source, msg.buffer)) {
      self.scheduleTileRender();
    }
    return;
  }

  if (msg.type === 'tileLayerPatch') {
    if (msg.epoch < self.tileEpoch) return;
    if (
      self.renderer?.patchTileLayers(msg.coord, {
        polygons: msg.polygons,
        lines: msg.lines,
        symbols: msg.symbols,
      })
    ) {
      self.scheduleTileRender();
    }
    return;
  }

  if (msg.type === 'tileLinePatch') {
    if (msg.epoch < self.tileEpoch) return;
    if (self.renderer?.patchTileLine(msg.coord, msg.source, msg.buffer)) {
      self.scheduleTileRender();
    }
    return;
  }

  if (msg.type === 'tileSymbolPatch') {
    if (msg.epoch < self.tileEpoch) return;
    if (self.renderer?.patchTileSymbol(msg.coord, msg.source, msg.buffer)) {
      self.scheduleTileRender();
    }
    return;
  }

  if (msg.type === 'cityA11y') {
    if (msg.epoch < self.tileEpoch) return;
    self.cityA11yInFlight.delete(msg.settlementId);
    self.cityA11yCache.set(msg.settlementId, {
      wards: msg.wards,
      landmarks: msg.landmarks,
    });
    self.cityA11yVersion++;
    if (self.pendingCityItem?.settlementId === msg.settlementId) {
      self.goToCityItem(msg.settlementId, self.pendingCityItem.item);
    }
    if (
      self.pendingEnterSettlementId === msg.settlementId &&
      self.zoom >= STREET_A11Y_MIN_ZOOM
    ) {
      self.pendingEnterSettlementId = null;
      const settlementName =
        self.summary?.settlements.find((s) => s.id === msg.settlementId)?.name ?? 'settlement';
      self.completeCityEntry(msg.settlementId, settlementName);
    }
    return;
  }

  if (msg.type === 'hitResult') {
    if (self.inspectRequest && msg.requestId === self.inspectRequest.requestId) {
      const { lon, lat, feature, forcedVolcanoId, forcedNaturalLandmarkId } = self.inspectRequest;
      self.inspectRequest = null;
      self.inspected = {
        lon,
        lat,
        hit: msg.result,
        feature,
        territory: null,
        forcedVolcanoId: forcedVolcanoId ?? null,
        forcedNaturalLandmarkId: forcedNaturalLandmarkId ?? null,
      };
      return;
    }
    if (msg.requestId >= self.minValidHitRequestId) {
      self.hoveredHit = msg.result;
    }
    self.hitTestInFlight = false;
    if (self.pendingHitCoords && self.summary) {
      const next = self.pendingHitCoords;
      self.pendingHitCoords = null;
      self.dispatchHitTest(next.lon, next.lat);
    }
  }
}
