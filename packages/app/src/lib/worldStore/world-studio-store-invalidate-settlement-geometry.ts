// `worldStudioStoreOnCameraMoved`, `worldStudioStoreNewWorld`, `worldStudioStoreSetMapWidthKm`, `worldStudioStoreSyncRendererTransportLayers`, `worldStudioStoreSetTravelSpeedKmh` and what goes with them.
import { tickProgress } from '../loading-progress.js';
import { type MapA11yFeature, STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import { generateRequestFor } from '../persistence/recipe.js';
import { worldCurrentSaveSlice, worldNameSlice, worldRecipeSlice } from '../persistence/slices/index.js';
import { worldSettingsOf } from '../persistence/studio-session.svelte.js';
import { crashProgress, retryPlan } from '../pipeline-replies.js';
import {
  effectiveLayerVisibility,
  MAX_TRAVEL_SPEED_KMH,
  MIN_TRAVEL_SPEED_KMH,
  type TravelMode,
} from '../studioHelpers.js';
import type { WorldStudioStore } from './world-studio-store.js';
import { DEFAULT_MAP_WIDTH_KM, type GeoBounds, MAX_MAP_WIDTH_KM, MIN_MAP_WIDTH_KM } from '@fantasy-maps/core';

/** `WorldStudioStore.onCameraMoved`. */
export function worldStudioStoreOnCameraMoved(self: WorldStudioStore): void {
  self.syncCameraFromRenderer();
  if (self.zoom < STREET_A11Y_MIN_ZOOM && self.activeStreetSettlementId !== null) {
    self.activeStreetSettlementId = null;
    self.pendingEnterSettlementId = null;
    self.pendingFocusFeatureId = null;
  }
  self.prewarmVisibleSettlements();
  self.saveCamera();
  self.ensureVisibleCityA11y();
}

/**
 * Starts a new world: a new seed, built now. It is a different world from the one shown, so it
 * has no name and no save yet.
 */
export function worldStudioStoreNewWorld(self: WorldStudioStore): void {
  self.saveOrder.begin();
  self.randomizeSeed();
  worldNameSlice.set({ name: null });
  worldCurrentSaveSlice.set(null);
  self.savedWorld = null;
  // A different world: the hand edits of the one shown do not come with it.
  const recipe = worldRecipeSlice.value;
  if (recipe && recipe.edits.length > 0) worldRecipeSlice.set({ base: recipe.base, edits: [] });
  self.regenerate();
}

/** `WorldStudioStore.setMapWidthKm`. */
export function worldStudioStoreSetMapWidthKm(self: WorldStudioStore, widthKm: number): void {
  self.mapWidthKm = Math.round(
    Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, Number(widthKm) || DEFAULT_MAP_WIDTH_KM)),
  );
}

/** `WorldStudioStore.syncRendererTransportLayers`. */
export function worldStudioStoreSyncRendererTransportLayers(self: WorldStudioStore): void {
  if (!self.renderer) return;
  const baseById = new Map(self.activeStyle.layers.map((l) => [l.id, l.visible !== false]));
  self.renderer.syncLayerVisibilities((id, fallback) =>
    effectiveLayerVisibility(id, baseById.get(id) ?? fallback, self.builtTransportTech),
  );
  self.requestRender();
}

/** `WorldStudioStore.setTravelSpeedKmh`. */
export function worldStudioStoreSetTravelSpeedKmh(self: WorldStudioStore, mode: TravelMode, kmh: number): void {
  if (!Number.isFinite(kmh)) return;
  const v = Math.min(MAX_TRAVEL_SPEED_KMH, Math.max(MIN_TRAVEL_SPEED_KMH, kmh));
  self.travelSpeedsKmh = { ...self.travelSpeedsKmh, [mode]: v };
}

/** Re-runs the failed run (after an error). */
export function worldStudioStoreRetryGeneration(self: WorldStudioStore): void {
  // A crashed worker lost its world: rebuild the recorded one (restoreWorld restarts the worker).
  if (self.worker.crashed) {
    self.restoreWorld();
    return;
  }
  const plan = retryPlan(self.lastRunWasReplay, self.lastPipelineRequest);
  if (plan === 'restore') self.restoreWorld();
  else if (plan === 'generate') self.generate();
  else self.postPipeline(plan.req, false);
}

/**
 * A restart left the worker crashed: nothing can run, so the studio shows the failure with
 * Retry instead of a run that never finishes.
 */
export function worldStudioStoreFailStillCrashed(self: WorldStudioStore): void {
  const message = self.lastCrashMessage ?? 'The world worker could not start.';
  self.progress = crashProgress(self.progress, message, () => self.idleCrashProgress());
  self.isGenerating = false;
  self.errorMessage = message;
}

/** Hides a failed loading overlay without retrying. */
export function worldStudioStoreDismissProgress(self: WorldStudioStore): void {
  self.awaitingFirstPaint = false;
  self.firstTilesTargetSeq = null;
  self.clearFirstTilesTimer();
  self.progress = null;
}

/** Advances the progress bar with the clock between worker events. */
export function worldStudioStoreTickProgress(self: WorldStudioStore): void {
  if (!self.progress) return;
  const next = tickProgress(self.progress, performance.now());
  if (next !== self.progress) self.progress = next;
}

/** `WorldStudioStore.clearFirstTilesTimer`. */
export function worldStudioStoreClearFirstTilesTimer(self: WorldStudioStore): void {
  if (self.firstTilesTimer !== null) {
    clearTimeout(self.firstTilesTimer);
    self.firstTilesTimer = null;
  }
}

/** Marks an awaited post-generation paint frame as rendered and finishes first-tiles when idle. */
export function worldStudioStoreNotifyPaintRendered(self: WorldStudioStore): void {
  if (!self.awaitingFirstPaint) return;
  self.awaitingFirstPaint = false;
  self.maybeFinishFirstTiles();
}

/** `WorldStudioStore.prewarmSettlement`. */
export function worldStudioStorePrewarmSettlement(self: WorldStudioStore, settlementId: number): void {
  if (self.isGenerating || !self.summary || self.prewarmedSettlementIds.has(settlementId)) return;
  self.prewarmedSettlementIds.add(settlementId);
  self.post({
    type: 'prewarmSettlement',
    epoch: self.tileEpoch,
    settlementId,
  });
}

/** `WorldStudioStore.generate`. */
export function worldStudioStoreGenerate(self: WorldStudioStore): void {
  const parsedSeed = Number(self.worldSeed);
  self.worldSeed =
    Number.isFinite(parsedSeed) && parsedSeed >= 0 ? Math.trunc(parsedSeed) >>> 0 : 2026;

  self.postPipeline(generateRequestFor(worldSettingsOf(self), worldRecipeSlice.value?.edits));
}

/**
 * Invalidates cached tiles overlapping `bounds` in the worker without flashing black.
 * Hook for future regional user-specific edits (heightmap sculpting, border/culture painting, routes).
 */
export function worldStudioStoreInvalidateTileRegion(self: WorldStudioStore, bounds: GeoBounds): void {
  self.post({ type: 'invalidateRegion', bounds });
  self.renderer?.markDirty();
  self.requestRender();
}

/**
 * Invalidates a settlement's synthesized geometry and overlapping tiles in the worker.
 * Hook for future city copy-on-edit (wards, streets, buildings, landmarks).
 */
export function worldStudioStoreInvalidateSettlementGeometry(self: WorldStudioStore, settlementId: number, bounds?: GeoBounds): void {
  self.prewarmedSettlementIds.delete(settlementId);
  self.cityA11yCache.delete(settlementId);
  self.cityA11yVersion++;
  self.post({ type: 'invalidateSettlement', settlementId, bounds });
  self.renderer?.markDirty();
  self.requestRender();
}

/** `WorldStudioStore.inspectAt`. */
export function worldStudioStoreInspectAt(self: WorldStudioStore, lon: number, lat: number): void {
  if (!self.summary) {
    self.pendingHitCoords = { lon, lat };
    return;
  }
  if (self.hitTestInFlight) {
    self.pendingHitCoords = { lon, lat };
    return;
  }
  self.dispatchHitTest(lon, lat);
}

/** Opens the inspector on the place at `lon`, `lat` (once the worker has looked it up). */
export function worldStudioStoreInspectPlace(
  self: WorldStudioStore,
  lon: number,
  lat: number,
  feature: MapA11yFeature | null = null,
  opts?: { forcedVolcanoId?: number | null; forcedNaturalLandmarkId?: string | null },
): void {
  if (!self.summary) return;
  const requestId = self.nextRequestId++;
  self.inspectRequest = {
    requestId,
    lon,
    lat,
    feature,
    forcedVolcanoId: opts?.forcedVolcanoId ?? null,
    forcedNaturalLandmarkId: opts?.forcedNaturalLandmarkId ?? null,
  };
  // Never the place before under the new place's name: closed until the new place is looked up.
  if (self.inspected && (self.inspected.lon !== lon || self.inspected.lat !== lat)) self.inspected = null;
  self.post({ type: 'hitTest', requestId, lon, lat, zoom: self.zoom });
}

/** `WorldStudioStore.dispatchHitTest`. */
export function worldStudioStoreDispatchHitTest(self: WorldStudioStore, lon: number, lat: number): void {
  self.hitTestInFlight = true;
  self.post({
    type: 'hitTest',
    requestId: self.nextRequestId++,
    lon,
    lat,
    zoom: self.zoom,
  });
}

/** `WorldStudioStore.requestRender`. */
export function worldStudioStoreRequestRender(self: WorldStudioStore): void {
  if (self.renderScheduler) {
    self.renderScheduler();
  } else {
    self.renderer?.renderFrame(performance.now());
  }
}

/** Requests street-level ward and landmark metadata for a settlement when not cached or in flight. */
export function worldStudioStoreEnsureCityA11y(self: WorldStudioStore, settlementId: number): void {
  if (!self.summary || self.isGenerating) return;
  if (self.cityA11yCache.has(settlementId) || self.cityA11yInFlight.has(settlementId)) return;
  self.cityA11yInFlight.add(settlementId);
  self.post({
    type: 'requestCityA11y',
    requestId: self.nextRequestId++,
    epoch: self.tileEpoch,
    settlementId,
  });
}
