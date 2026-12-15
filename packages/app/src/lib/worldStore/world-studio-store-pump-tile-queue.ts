// `worldStudioStorePruneOffscreenTileRequests`, `worldStudioStoreScheduleIdlePrefetch`, `worldStudioStorePumpPrefetchQueue`, `worldStudioStorePrewarmVisibleSettlements`, `worldStudioStoreFinishShownWorld`, `worldStudioStorePreparePipelineTransition` and what goes with them.
import type { WorldSummary } from '../../worker/protocol.js';
import { markLoad } from '../perf-marks.js';
import { computePrefetchCandidates, pickBestTileIndex, tileCoordKey } from '../tile-scheduler.js';
import type { WorldStudioStore } from './world-studio-store.js';
import type { TileCoord } from '@fantasy-maps/core';

/** `WorldStudioStore.pruneOffscreenTileRequests`. */
export function worldStudioStorePruneOffscreenTileRequests(self: WorldStudioStore): void {
  if (!self.renderer || (self.tileRequestQueue.length === 0 && self.inFlightVisibleCoords.size === 0)) {
    return;
  }
  const visKeys = new Set(self.renderer.camera.visibleTiles(20).map(tileCoordKey));
  const kept: TileCoord[] = [];
  const cancelled: TileCoord[] = [];
  for (const c of self.tileRequestQueue) {
    const k = tileCoordKey(c);
    if (visKeys.has(k)) {
      kept.push(c);
    } else {
      self.queuedTileKeys.delete(k);
      self.renderer.cancelTile(c);
      cancelled.push(c);
    }
  }
  for (const [k, c] of self.inFlightVisibleCoords.entries()) {
    if (!visKeys.has(k)) {
      self.inFlightVisibleCoords.delete(k);
      self.renderer.cancelTile(c);
      cancelled.push(c);
    }
  }
  if (cancelled.length > 0) {
    self.tileRequestQueue = kept;
    self.inFlightTiles = self.inFlightVisibleCoords.size;
    self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
    self.post({ type: 'cancelTiles', epoch: self.tileEpoch, coords: cancelled });
    self.pumpTileQueue();
  }
}

/** `WorldStudioStore.scheduleIdlePrefetch`. */
export function worldStudioStoreScheduleIdlePrefetch(self: WorldStudioStore): void {
  if (
    self.isGenerating ||
    !self.summary ||
    !self.renderer ||
    self.tileRequestQueue.length > 0 ||
    self.inFlightTiles > 0 ||
    self.prefetchTimer !== null
  ) {
    return;
  }
  self.prefetchTimer = setTimeout(() => {
    self.prefetchTimer = null;
    if (
      self.isGenerating ||
      !self.summary ||
      !self.renderer ||
      self.tileRequestQueue.length > 0 ||
      self.inFlightTiles > 0
    ) {
      return;
    }
    const visible = self.renderer.camera.visibleTiles(20);
    const candidates = computePrefetchCandidates(
      visible,
      self.summary.meta.bounds,
      self.centerLon,
      self.centerLat,
      8,
    );
    for (const c of candidates) {
      const k = tileCoordKey(c);
      if (
        self.renderer.hasFreshTile(c) ||
        self.queuedTileKeys.has(k) ||
        self.inFlightVisibleCoords.has(k) ||
        self.queuedPrefetchKeys.has(k) ||
        self.inFlightPrefetchKeys.has(k)
      ) {
        continue;
      }
      self.queuedPrefetchKeys.add(k);
      self.prefetchQueue.push(c);
    }
    self.pumpPrefetchQueue();
  }, 120);
}

/** `WorldStudioStore.pumpPrefetchQueue`. */
export function worldStudioStorePumpPrefetchQueue(self: WorldStudioStore): void {
  if (self.isGenerating || self.tileRequestQueue.length > 0 || self.inFlightTiles > 0) return;
  while (
    self.inFlightPrefetchKeys.size < (self.constructor as typeof WorldStudioStore).MAX_CONCURRENT_PREFETCH_REQUESTS &&
    self.prefetchQueue.length > 0
  ) {
    const coord = self.prefetchQueue.shift();
    if (!coord) break;
    const k = tileCoordKey(coord);
    self.queuedPrefetchKeys.delete(k);
    if (self.renderer?.hasFreshTile(coord) || self.inFlightVisibleCoords.has(k)) continue;
    self.inFlightPrefetchKeys.add(k);
    const reqId = self.nextRequestId++;
    self.inFlightTileRequestIds.set(reqId, k);
    self.post({
      type: 'requestTile',
      requestId: reqId,
      epoch: self.tileEpoch,
      coord,
      priority: 'prefetch',
    });
  }
}

/** `WorldStudioStore.prewarmVisibleSettlements`. */
export function worldStudioStorePrewarmVisibleSettlements(self: WorldStudioStore): void {
  if (self.isGenerating || !self.summary || !self.renderer || self.zoom < 9) return;
  const cam = self.renderer.camera;
  let bestId = -1;
  let bestDistSq = Infinity;
  const cx = cam.widthPx * 0.5;
  const cy = cam.heightPx * 0.5;
  for (const s of self.summary.settlements) {
    if (self.prewarmedSettlementIds.has(s.id)) continue;
    const [sx, sy] = cam.lonLatToScreen(s.lon, s.lat);
    if (sx < -64 || sx > cam.widthPx + 64 || sy < -64 || sy > cam.heightPx + 64) continue;
    const d2 = (sx - cx) ** 2 + (sy - cy) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      bestId = s.id;
    }
  }
  if (bestId >= 0) self.prewarmSettlement(bestId);
}

/**
 * The finished form of the world already shown has arrived: its tiles seamlessly replace the
 * ones on screen where the camera stands (no black flash!), and any request held meanwhile is sent.
 */
export function worldStudioStoreFinishShownWorld(self: WorldStudioStore, summary: WorldSummary): void {
  markLoad('world-complete');
  self.worldSeq++;
  self.summary = summary;
  self.updateOverviewTiles(summary.meta.bounds);
  // Tiles and hit tests asked of the unfinished world are no longer wanted.
  self.hitTestInFlight = false;
  self.minValidHitRequestId = self.nextRequestId;
  self.resetTileQueues();
  self.tileEpoch++;
  self.post({ type: 'cancelBelowZoom', minEpoch: self.tileEpoch });
  self.ensureReligionsOverlayLoaded();
  self.ensureLanguagesOverlayLoaded();
  self.ensureCulturesOverlayLoaded();
  self.ensureProvincesOverlayLoaded();
  self.ensureMunicipalitiesOverlayLoaded();
  self.ensureLandUseOverlayLoaded();
  if (self.renderer) {
    // Keep previous world tiles visible as seamless placeholders while fresh railway tiles stream in.
    self.hasStalePlaceholderTiles = true;
    self.renderer.invalidateTilesKeepVisuals();
    self.renderer.uploadGlyphAtlas(summary.glyphAtlas);
    self.renderer.renderFrame(performance.now());
  }
  self.inspectAt(self.cursorLon, self.cursorLat);
  self.maybeFinishFirstTiles();
  const held = self.heldRequest;
  self.heldRequest = null;
  if (held?.kind === 'pipeline') self.postPipeline(held.req, held.record);
  else if (held?.kind === 'load') self.loadSave(held.id).catch(() => {});
}

/** `WorldStudioStore.preparePipelineTransition`. */
export function worldStudioStorePreparePipelineTransition(self: WorldStudioStore): void {
  self.awaitingFirstPaint = false;
  self.clearFirstTilesTimer();
  self.hitTestInFlight = false;
  self.minValidHitRequestId = self.nextRequestId;
  self.pendingHitCoords = null;
  self.pendingCityItem = null;
  self.closeInspector();
  self.resetTileQueues();
  self.focusedFeature = null;
  self.viewReturnStack = [];
  self.activeStreetSettlementId = null;
  self.pendingEnterSettlementId = null;
  self.pendingFocusFeatureId = null;
  self.suppressNextFocusCenterId = null;
  self.cityA11yCache.clear();
  self.cityA11yInFlight.clear();
  self.cityA11yVersion++;
  self.isGenerating = true;
  self.errorMessage = null;
  self.tileEpoch++;
  self.post({ type: 'cancelBelowZoom', minEpoch: self.tileEpoch });
}

/** `WorldStudioStore.requestTile`. */
export function worldStudioStoreRequestTile(self: WorldStudioStore, coord: TileCoord): void {
  if (self.isGenerating || !self.summary) {
    // Keep renderer.pendingTiles in sync: never strand pre-world or mid-generation tiles in the queue.
    self.renderer?.cancelTile(coord);
    return;
  }
  const key = tileCoordKey(coord);
  if (self.inFlightVisibleCoords.has(key)) return;
  if (self.queuedTileKeys.has(key)) {
    if (self.inFlightTiles < (self.constructor as typeof WorldStudioStore).MAX_CONCURRENT_TILE_REQUESTS) {
      self.pumpTileQueue();
    }
    return;
  }
  // If already in-flight as a background prefetch, promote it to visible without duplicating work.
  if (self.inFlightPrefetchKeys.has(key)) {
    self.inFlightVisibleCoords.set(key, coord);
    self.inFlightTiles = self.inFlightVisibleCoords.size;
    self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
    return;
  }
  self.queuedTileKeys.add(key);
  self.tileRequestQueue.push(coord);
  self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
  self.cancelPendingPrefetch();
  self.pumpTileQueue();
}

/** `WorldStudioStore.pumpTileQueue`. */
export function worldStudioStorePumpTileQueue(self: WorldStudioStore): void {
  if (self.isGenerating) return;
  const targetZ = Math.min(20, Math.max(0, Math.floor(self.zoom)));
  if (self.tileRequestQueue.length > 0 || self.inFlightVisibleCoords.size > 0) {
    // Prune queued and in-flight tiles at obsolete zooms after rapid wheel zoom
    const kept: TileCoord[] = [];
    const cancelled: TileCoord[] = [];
    for (const c of self.tileRequestQueue) {
      if (c.z === targetZ) {
        kept.push(c);
      } else {
        self.queuedTileKeys.delete(tileCoordKey(c));
        self.renderer?.cancelTile(c);
        cancelled.push(c);
      }
    }
    for (const [k, c] of self.inFlightVisibleCoords.entries()) {
      if (c.z !== targetZ) {
        self.inFlightVisibleCoords.delete(k);
        self.renderer?.cancelTile(c);
        cancelled.push(c);
      }
    }
    self.tileRequestQueue = kept;
    self.inFlightTiles = self.inFlightVisibleCoords.size;
    if (cancelled.length > 0) {
      self.post({ type: 'cancelTiles', epoch: self.tileEpoch, coords: cancelled });
    }
  }
  while (
    self.inFlightTiles < (self.constructor as typeof WorldStudioStore).MAX_CONCURRENT_TILE_REQUESTS &&
    self.tileRequestQueue.length > 0
  ) {
    const bestIdx = pickBestTileIndex(
      self.tileRequestQueue,
      targetZ,
      self.centerLon,
      self.centerLat,
    );
    if (bestIdx < 0) break;
    const [coord] = self.tileRequestQueue.splice(bestIdx, 1);
    if (!coord) break;
    const k = tileCoordKey(coord);
    self.queuedTileKeys.delete(k);
    self.inFlightVisibleCoords.set(k, coord);
    self.inFlightTiles = self.inFlightVisibleCoords.size;
    const reqId = self.nextRequestId++;
    self.inFlightTileRequestIds.set(reqId, k);
    self.post({
      type: 'requestTile',
      requestId: reqId,
      epoch: self.tileEpoch,
      coord,
      priority: 'visible',
    });
  }
  self.pendingTileCount = self.tileRequestQueue.length + self.inFlightTiles;
}
