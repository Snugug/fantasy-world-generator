// `worldStudioStorePrewarmVisibleSettlements`, `worldStudioStorePreparePipelineTransition`.
import type { WorldStudioStore } from './world-studio-store.js';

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

/** `WorldStudioStore.preparePipelineTransition`. */
export function worldStudioStorePreparePipelineTransition(self: WorldStudioStore): void {
  self.awaitingFirstPaint = false;
  self.firstTilesTargetSeq = null;
  self.hoverAfterFirstTiles = null;
  self.clearFirstTilesTimer();
  self.hitTestInFlight = false;
  self.minValidHitRequestId = self.nextRequestId;
  self.pendingHitCoords = null;
  self.pendingCityItem = null;
  self.closeInspector();
  self.pendingTileCount = 0;
  self.prewarmedSettlementIds.clear();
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
}
