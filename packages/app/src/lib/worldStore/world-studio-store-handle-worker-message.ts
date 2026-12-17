// `worldStudioStoreHandleWorkerMessage`.
import type { WorkerResponse } from '../../worker/protocol.js';
import { applyProgress, failProgress, markMadeBefore } from '../loading-progress.js';
import { STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import { markLoad, measureLoad } from '../perf-marks.js';
import { routePipelineReply } from '../pipeline-replies.js';
import { tileCoordKey } from '../tile-scheduler.js';
import { worldStudioStoreApplyGenerated } from './world-studio-store-apply-generated.js';
import type { WorldStudioStore } from './world-studio-store.js';

type Reply<T extends WorkerResponse['type']> = Extract<WorkerResponse, { type: T }>;

/** `WorldStudioStore.handleWorkerMessage`. */
export function worldStudioStoreHandleWorkerMessage(self: WorldStudioStore, msg: WorkerResponse): void {
  if (!self.workerReadyMarked) {
    // First reply of any kind: the worker module has loaded and is running.
    self.workerReadyMarked = true;
    markLoad('worker-ready');
    self.resolveWorkerStarted();
  }
  switch (msg.type) {
    case 'progress':
      return onProgress(self, msg);
    case 'error':
      return onError(self, msg);
    case 'madeBefore':
      if (self.progress) self.progress = markMadeBefore(self.progress, msg.requestId, performance.now());
      return;
    case 'cacheMiss':
      if (msg.requestId === self.activePipelineRequestId) self.replayRecipe();
      return;
    case 'generated':
      return worldStudioStoreApplyGenerated(self, msg);
    case 'tile':
      return onTile(self, msg);
    case 'tilePolygonPatch':
    case 'tileLayerPatch':
    case 'tileLinePatch':
    case 'tileSymbolPatch':
      return onTilePatch(self, msg);
    case 'cityA11y':
      return onCityA11y(self, msg);
    case 'hitResult':
      return onHitResult(self, msg);
  }
}

function onProgress(self: WorldStudioStore, msg: Reply<'progress'>): void {
  markLoad(`stage:${msg.stage}:${msg.phase}`);
  if (msg.phase === 'end') {
    measureLoad(`stage:${msg.stage}`, `stage:${msg.stage}:start`, `stage:${msg.stage}:end`);
  }
  if (self.progress && msg.requestId === self.activePipelineRequestId) {
    self.progress = applyProgress(self.progress, msg, performance.now());
  }
}

function onError(self: WorldStudioStore, msg: Reply<'error'>): void {
  const failedTileKey = self.inFlightTileRequestIds.get(msg.requestId);
  if (failedTileKey !== undefined) return onTileError(self, msg.requestId, failedTileKey);
  const route = routePipelineReply(msg, self.pipelineRouting());
  if (route === 'ignore') return;
  if (self.progress && msg.requestId === self.activePipelineRequestId) {
    self.clearFirstTilesTimer();
    self.progress = failProgress(self.progress, msg.message);
  }
  self.isGenerating = false;
  self.hitTestInFlight = false;
  self.resetTileQueues();
  self.cityA11yInFlight.clear();
  self.errorMessage = msg.message;
  self.maybeFinishFirstTiles();
}

function onTileError(self: WorldStudioStore, requestId: number, failedTileKey: string): void {
  self.inFlightTileRequestIds.delete(requestId);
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
}

function onTile(self: WorldStudioStore, msg: Reply<'tile'>): void {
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
}

function onTilePatch(
  self: WorldStudioStore,
  msg: Reply<'tilePolygonPatch' | 'tileLayerPatch' | 'tileLinePatch' | 'tileSymbolPatch'>,
): void {
  if (msg.epoch < self.tileEpoch) return;
  const renderer = self.renderer;
  let patched: boolean | undefined;
  if (msg.type === 'tilePolygonPatch') patched = renderer?.patchTilePolygon(msg.coord, msg.source, msg.buffer);
  else if (msg.type === 'tileLinePatch') patched = renderer?.patchTileLine(msg.coord, msg.source, msg.buffer);
  else if (msg.type === 'tileSymbolPatch') patched = renderer?.patchTileSymbol(msg.coord, msg.source, msg.buffer);
  else {
    patched = renderer?.patchTileLayers(msg.coord, { polygons: msg.polygons, lines: msg.lines, symbols: msg.symbols });
  }
  if (patched) self.scheduleTileRender();
}

function onCityA11y(self: WorldStudioStore, msg: Reply<'cityA11y'>): void {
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
}

function onHitResult(self: WorldStudioStore, msg: Reply<'hitResult'>): void {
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
