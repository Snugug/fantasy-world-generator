// `WorldStudioStoreActions2`.
import { cellBucket, type ProgressState, startProgress, weightsFromTimings } from '../loading-progress.js';
import type { PipelineRequestBody } from '../persistence/recipe.js';
import { perfStageTimingsSlice } from '../persistence/slices/index.js';
import { DEFAULT_TRAVEL_SPEEDS_KMH, type TravelMode } from '../studioHelpers.js';
import { WorldStudioStoreActions1 } from './world-studio-store-actions1.js';
import { postEdit } from './world-studio-store-apply-edited.js';
import { renameCountry } from './world-studio-store-rename-country.js';
import {
  worldStudioStoreSelectBuiltInStyle,
  worldStudioStoreToggleLayer,
  worldStudioStoreToggleOverlay,
} from './world-studio-store-ensure-religions-overlay-loaded.js';
import {
  worldStudioStoreClearFirstTilesTimer,
  worldStudioStoreDismissProgress,
  worldStudioStoreFailStillCrashed,
  worldStudioStoreGenerate,
  worldStudioStoreInspectAt,
  worldStudioStoreInvalidateSettlementGeometry,
  worldStudioStoreInvalidateTileRegion,
  worldStudioStoreNotifyPaintRendered,
  worldStudioStorePrewarmSettlement,
  worldStudioStoreRetryGeneration,
  worldStudioStoreSetTravelSpeedKmh,
  worldStudioStoreSyncRendererTransportLayers,
  worldStudioStoreTickProgress,
} from './world-studio-store-invalidate-settlement-geometry.js';
import {
  worldStudioStorePreparePipelineTransition,
  worldStudioStorePrewarmVisibleSettlements,
} from './world-studio-store-pump-tile-queue.js';
import {
  worldStudioStoreFinishFirstTiles,
  worldStudioStorePostPipeline,
  worldStudioStoreRegenerate,
  worldStudioStoreStartFirstTiles,
} from './world-studio-store-save-world.js';
import type { WorldStudioStore } from './world-studio-store.js';
import type { GeoBounds, LandmassTemplate, WorldEdit } from '@fantasy-maps/core';
import type { TemplatePreviewSheetSpec } from '../../worker/protocol.js';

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

  /** Starts a pipeline request: resets hit state, starts progress, posts with a fresh requestId. */
  postPipeline(this: WorldStudioStore, req: PipelineRequestBody, record = true): void {
    return worldStudioStorePostPipeline(this, req, record);
  }

  /** Names country `polityId` `rawName`; its generated name, or no name, undoes the rename. */
  renameCountry(this: WorldStudioStore, polityId: number, rawName: string): void {
    return renameCountry(this, polityId, rawName);
  }

  /** Shows the recipe's world with the hand edits `edits`, without rebuilding the map where it can. */
  postEdit(this: WorldStudioStore, edits: readonly WorldEdit[]): void {
    return postEdit(this, edits);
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
    if (this.pendingTileCount === 0) this.finishFirstTiles(false);
  }

  /** Marks an awaited post-generation paint frame as rendered and finishes first-tiles when idle. */
  notifyPaintRendered(this: WorldStudioStore): void {
    return worldStudioStoreNotifyPaintRendered(this);
  }

  finishFirstTiles(this: WorldStudioStore, timedOut: boolean): void {
    return worldStudioStoreFinishFirstTiles(this, timedOut);
  }

  prewarmSettlement(this: WorldStudioStore, settlementId: number): void {
    return worldStudioStorePrewarmSettlement(this, settlementId);
  }

  prewarmVisibleSettlements(this: WorldStudioStore): void {
    return worldStudioStorePrewarmVisibleSettlements(this);
  }

  preparePipelineTransition(this: WorldStudioStore): void {
    return worldStudioStorePreparePipelineTransition(this);
  }

  generate(this: WorldStudioStore): void {
    return worldStudioStoreGenerate(this);
  }

  /**
   * Invalidates cached tiles overlapping `bounds` in the worker without flashing black.
   * Hook for future regional user-specific edits (heightmap sculpting, border/culture painting, routes).
   */
  invalidateTileRegion(this: WorldStudioStore, bounds: GeoBounds): void {
    return worldStudioStoreInvalidateTileRegion(this, bounds);
  }

  /**
   * Invalidates a settlement's synthesized geometry and overlapping tiles in the worker.
   * Hook for future city copy-on-edit (wards, streets, buildings, landmarks).
   */
  invalidateSettlementGeometry(this: WorldStudioStore, settlementId: number, bounds?: GeoBounds): void {
    return worldStudioStoreInvalidateSettlementGeometry(this, settlementId, bounds);
  }

  selectBuiltInStyle(this: WorldStudioStore, styleId: string): void {
    return worldStudioStoreSelectBuiltInStyle(this, styleId);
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

  /** Renders a batch of full-resolution template previews on the world worker (off main thread). */
  renderTemplatePreviews(
    this: WorldStudioStore,
    templates: readonly LandmassTemplate[],
    width: number,
    height: number,
    spec: TemplatePreviewSheetSpec,
    priority?: 'idle' | 'eager',
  ): Promise<{ width: number; height: number; rgba: Uint8Array }> {
    if (this.worker.crashed) {
      return Promise.reject(new Error('World worker is not running'));
    }
    const requestId = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pendingTemplatePreviews.set(requestId, { resolve, reject });
      this.worker.post({
        type: 'renderTemplatePreviews',
        requestId,
        templates,
        width,
        height,
        spec,
        ...(priority ? { priority } : {}),
      });
    });
  }
}
