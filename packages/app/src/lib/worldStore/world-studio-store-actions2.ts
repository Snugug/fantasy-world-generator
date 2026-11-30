// `WorldStudioStoreActions2`.
import type { WorldSummary } from '../../worker/protocol.js';
import { cellBucket, type ProgressState, startProgress, weightsFromTimings } from '../loading-progress.js';
import type { PipelineRequestBody } from '../persistence/recipe.js';
import { perfStageTimingsSlice } from '../persistence/slices/index.js';
import { DEFAULT_TRAVEL_SPEEDS_KMH, type TravelMode } from '../studioHelpers.js';
import { computeOverviewTiles, tileCoordKey } from '../tile-scheduler.js';
import { WorldStudioStoreActions1 } from './world-studio-store-actions1.js';
import {
  worldStudioStoreCollectOrderedCachedCoords,
  worldStudioStoreCollectOrderedCachedTileCoords,
  worldStudioStoreEnsureLanguagesOverlayLoaded,
  worldStudioStoreEnsureReligionsOverlayLoaded,
  worldStudioStoreSelectBuiltInStyle,
  worldStudioStoreToggleLayer,
  worldStudioStoreToggleOverlay,
} from './world-studio-store-ensure-religions-overlay-loaded.js';
import {
  worldStudioStoreCancelPendingPrefetch,
  worldStudioStoreClearFirstTilesTimer,
  worldStudioStoreDismissProgress,
  worldStudioStoreEnsureCulturesOverlayLoaded,
  worldStudioStoreEnsureLandUseOverlayLoaded,
  worldStudioStoreEnsureMunicipalitiesOverlayLoaded,
  worldStudioStoreEnsureProvincesOverlayLoaded,
  worldStudioStoreFailStillCrashed,
  worldStudioStoreGenerate,
  worldStudioStoreInspectAt,
  worldStudioStoreInvalidateSettlementGeometry,
  worldStudioStoreInvalidateTileRegion,
  worldStudioStoreNotifyPaintRendered,
  worldStudioStorePostPipeline2,
  worldStudioStorePrewarmSettlement,
  worldStudioStoreRetryGeneration,
  worldStudioStoreSetTravelSpeedKmh,
  worldStudioStoreSyncRendererTransportLayers,
  worldStudioStoreTickProgress,
} from './world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStoreFinishShownWorld,
  worldStudioStorePreparePipelineTransition,
  worldStudioStorePrewarmVisibleSettlements,
  worldStudioStorePruneOffscreenTileRequests,
  worldStudioStorePumpPrefetchQueue,
  worldStudioStorePumpTileQueue,
  worldStudioStoreRequestTile,
  worldStudioStoreScheduleIdlePrefetch,
} from './world-studio-store-pump-tile-queue.js';
import {
  worldStudioStoreFinishFirstTiles,
  worldStudioStoreRegenerate,
  worldStudioStoreResetTileQueues,
  worldStudioStoreStartFirstTiles,
} from './world-studio-store-save-world.js';
import type { WorldStudioStore } from './world-studio-store.js';
import type { GeoBounds, TileCoord } from '@fantasy-maps/core';

/** Methods of `WorldStudioStore` (2 of 3); each hands its work to a function of its own. */
export class WorldStudioStoreActions2 extends WorldStudioStoreActions1 {
  /**
   * Applies the settings changed since the world was built: a request for the wanted settings,
   * labelled as the width or climate change where only that changed, else a full generate (a
   * rotation too). With nothing waiting it generates the world afresh. The camera stays where it
   * is unless the land itself moves (a new seed, template, format, rotation or width).
   */
  regenerate(this: WorldStudioStore): void {
    return worldStudioStoreRegenerate(this);
  }

  syncRendererTransportLayers(this: WorldStudioStore): void {
    return worldStudioStoreSyncRendererTransportLayers(this);
  }

  setTravelSpeedKmh(this: WorldStudioStore, mode: TravelMode, kmh: number): void {
    return worldStudioStoreSetTravelSpeedKmh(this, mode, kmh);
  }

  resetTravelSpeeds(this: WorldStudioStore): void {
    this.travelSpeedsKmh = { ...DEFAULT_TRAVEL_SPEEDS_KMH };
  }

  /** Starts a pipeline request: resets tile/hit state, starts progress, posts with a fresh requestId. */
  postPipeline(this: WorldStudioStore, 
    req: PipelineRequestBody,
    record = true,
  ): void {
    return worldStudioStorePostPipeline2(this, req, record);
  }

  /** Re-runs the failed run (after an error). */
  retryGeneration(this: WorldStudioStore): void {
    return worldStudioStoreRetryGeneration(this);
  }

  /**
   * A restart left the worker crashed: nothing can run, so the studio shows the failure with
   * Retry instead of a run that never finishes.
   */
  failStillCrashed(this: WorldStudioStore): void {
    return worldStudioStoreFailStillCrashed(this);
  }

  /** The run a crash while idle is shown as (then failed), so the overlay offers Retry. */
  idleCrashProgress(this: WorldStudioStore): ProgressState {
    const { weights, hasHistory } = weightsFromTimings(perfStageTimingsSlice.value, cellBucket(this.targetCellCount));
    return startProgress(this.activePipelineRequestId, 'generate', weights, performance.now(), hasHistory);
  }

  /** Hides a failed loading overlay without retrying. */
  dismissProgress(this: WorldStudioStore): void {
    return worldStudioStoreDismissProgress(this);
  }

  /** Advances the progress bar with the clock between worker events. */
  tickProgress(this: WorldStudioStore): void {
    return worldStudioStoreTickProgress(this);
  }

  clearFirstTilesTimer(this: WorldStudioStore): void {
    return worldStudioStoreClearFirstTilesTimer(this);
  }

  startFirstTiles(this: WorldStudioStore): void {
    return worldStudioStoreStartFirstTiles(this);
  }

  maybeFinishFirstTiles(this: WorldStudioStore): void {
    if (this.firstTilesTimer === null || this.awaitingFirstPaint) return;
    if (this.tileRequestQueue.length === 0 && this.inFlightTiles === 0) this.finishFirstTiles(false);
  }

  /** Marks an awaited post-generation paint frame as rendered and finishes first-tiles when idle. */
  notifyPaintRendered(this: WorldStudioStore): void {
    return worldStudioStoreNotifyPaintRendered(this);
  }

  finishFirstTiles(this: WorldStudioStore, timedOut: boolean): void {
    return worldStudioStoreFinishFirstTiles(this, timedOut);
  }

  resetTileQueues(this: WorldStudioStore): void {
    return worldStudioStoreResetTileQueues(this);
  }

  cancelPendingPrefetch(this: WorldStudioStore): void {
    return worldStudioStoreCancelPendingPrefetch(this);
  }

  updateOverviewTiles(this: WorldStudioStore, bounds: GeoBounds): void {
    const { tiles } = computeOverviewTiles(bounds, 4);
    this.overviewTileKeys = new Set(tiles.map(tileCoordKey));
  }

  pruneOffscreenTileRequests(this: WorldStudioStore): void {
    return worldStudioStorePruneOffscreenTileRequests(this);
  }

  scheduleIdlePrefetch(this: WorldStudioStore): void {
    return worldStudioStoreScheduleIdlePrefetch(this);
  }

  pumpPrefetchQueue(this: WorldStudioStore): void {
    return worldStudioStorePumpPrefetchQueue(this);
  }

  prewarmSettlement(this: WorldStudioStore, settlementId: number): void {
    return worldStudioStorePrewarmSettlement(this, settlementId);
  }

  prewarmVisibleSettlements(this: WorldStudioStore): void {
    return worldStudioStorePrewarmVisibleSettlements(this);
  }

  /**
   * The finished form of the world already shown has arrived: its tiles seamlessly replace the
   * ones on screen where the camera stands (no black flash!), and any request held meanwhile is sent.
   */
  finishShownWorld(this: WorldStudioStore, summary: WorldSummary): void {
    return worldStudioStoreFinishShownWorld(this, summary);
  }

  preparePipelineTransition(this: WorldStudioStore): void {
    return worldStudioStorePreparePipelineTransition(this);
  }

  generate(this: WorldStudioStore): void {
    return worldStudioStoreGenerate(this);
  }

  /**
   * Invalidates cached tiles overlapping `bounds` (GPU + IndexedDB) without flashing black.
   * Hook for future regional user-specific edits (heightmap sculpting, border/culture painting, routes).
   */
  invalidateTileRegion(this: WorldStudioStore, bounds: GeoBounds): void {
    return worldStudioStoreInvalidateTileRegion(this, bounds);
  }

  /**
   * Invalidates a settlement's synthesized geometry and overlapping tiles across worker pool, GPU,
   * and IndexedDB. Hook for future city copy-on-edit (wards, streets, buildings, landmarks).
   */
  invalidateSettlementGeometry(this: WorldStudioStore, settlementId: number, bounds?: GeoBounds): void {
    return worldStudioStoreInvalidateSettlementGeometry(this, settlementId, bounds);
  }

  requestTile(this: WorldStudioStore, coord: TileCoord): void {
    return worldStudioStoreRequestTile(this, coord);
  }

  pumpTileQueue(this: WorldStudioStore): void {
    return worldStudioStorePumpTileQueue(this);
  }

  selectBuiltInStyle(this: WorldStudioStore, styleId: string): void {
    return worldStudioStoreSelectBuiltInStyle(this, styleId);
  }

  collectOrderedCachedTileCoords(this: WorldStudioStore): TileCoord[] {
    return worldStudioStoreCollectOrderedCachedTileCoords(this);
  }

  /**
   * Lazily triggers Religions, Volcanoes, and Seismic Zones overlay compilation & cached-tile
   * patching only when enabled (or reloaded with them persisted ON). Cold loads pay 0 ms when off.
   */
  ensureReligionsOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureReligionsOverlayLoaded(this);
  }

  /**
   * Lazily triggers Languages overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  ensureLanguagesOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureLanguagesOverlayLoaded(this);
  }

  collectOrderedCachedCoords(this: WorldStudioStore): TileCoord[] {
    return worldStudioStoreCollectOrderedCachedCoords(this);
  }

  /**
   * Lazily triggers Cultures overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  ensureCulturesOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureCulturesOverlayLoaded(this);
  }

  /**
   * Lazily triggers Provinces overlay GeoJSON compilation & cached-tile patching only when the
   * user enables the overlay (or reloads with it persisted ON). Cold loads pay 0 ms when off.
   */
  ensureProvincesOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureProvincesOverlayLoaded(this);
  }

  /**
   * Lazily triggers Municipalities overlay GeoJSON compilation & cached-tile patching only when
   * enabled (or persisted ON). Cold loads pay 0 ms when off.
   */
  ensureMunicipalitiesOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureMunicipalitiesOverlayLoaded(this);
  }

  /**
   * Lazily triggers Land Use & Rural Sites overlay compilation & cached-tile patching only when
   * enabled (or persisted ON). Cold loads pay 0 ms when off.
   */
  ensureLandUseOverlayLoaded(this: WorldStudioStore): void {
    return worldStudioStoreEnsureLandUseOverlayLoaded(this);
  }

  toggleOverlay(this: WorldStudioStore, overlayId: string, visible: boolean): void {
    return worldStudioStoreToggleOverlay(this, overlayId, visible);
  }

  toggleLayer(this: WorldStudioStore, layerId: string, visible: boolean): void {
    return worldStudioStoreToggleLayer(this, layerId, visible);
  }

  inspectAt(this: WorldStudioStore, lon: number, lat: number): void {
    return worldStudioStoreInspectAt(this, lon, lat);
  }
}
