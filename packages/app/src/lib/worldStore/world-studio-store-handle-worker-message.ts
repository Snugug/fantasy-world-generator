// `worldStudioStoreHandleWorkerMessage`.
import type { WorkerResponse } from '../../worker/protocol.js';
import { applyProgress, failProgress, markMadeBefore } from '../loading-progress.js';
import { STREET_A11Y_MIN_ZOOM } from '../map-a11y/model.js';
import { markLoad, measureLoad } from '../perf-marks.js';
import { routePipelineReply } from '../pipeline-replies.js';
import { applyEdited, editRefused } from './world-studio-store-apply-edited.js';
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
    case 'edited':
      return applyEdited(self, msg);
    case 'editRefused':
      return editRefused(self, msg);
    case 'frameRendered':
      return onFrameRendered(self, msg);
    case 'capturedRgba':
      return onCapturedRgba(self, msg);
    case 'templatePreviews':
      return onTemplatePreviews(self, msg);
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
  const pendingCapture = self.pendingCaptures.get(msg.requestId);
  if (pendingCapture) {
    self.pendingCaptures.delete(msg.requestId);
    pendingCapture.reject(new Error(msg.message));
    return;
  }
  const pendingPreview = self.pendingTemplatePreviews.get(msg.requestId);
  if (pendingPreview) {
    self.pendingTemplatePreviews.delete(msg.requestId);
    pendingPreview.reject(new Error(msg.message));
    return;
  }
  if (self.inspectRequest && msg.requestId === self.inspectRequest.requestId) {
    console.error('[worldStore] hitTest failed:', msg.message);
    self.inspectRequest = null;
    self.hitTestInFlight = false;
    return;
  }
  const route = routePipelineReply(msg, self.pipelineRouting());
  if (route === 'ignore') return;
  if (self.progress && msg.requestId === self.activePipelineRequestId) {
    self.clearFirstTilesTimer();
    self.progress = failProgress(self.progress, msg.message);
  }
  self.isGenerating = false;
  self.hitTestInFlight = false;
  if (typeof self.renderer?.resetPendingFrames === 'function') {
    self.renderer.resetPendingFrames();
  }
  self.pendingTileCount = 0;
  self.prewarmedSettlementIds.clear();
  self.cityA11yInFlight.clear();
  self.errorMessage = msg.message;
  self.maybeFinishFirstTiles();
}

function onFrameRendered(self: WorldStudioStore, msg: Reply<'frameRendered'>): void {
  const effectivePending =
    typeof self.renderer?.acknowledgeFrame === 'function'
      ? self.renderer.acknowledgeFrame(msg.frameSeq, msg.pendingTiles)
      : msg.pendingTiles;
  self.pendingTileCount = effectivePending;
  const pendingTerrain = msg.pendingTerrainTiles ?? msg.pendingTiles;
  if (msg.visibleSymbols && self.renderer) {
    self.renderer.updateVisibleSymbols(msg.visibleSymbols, msg.symbolsFrameSeq);
    self.visibleSymbolsVersion++;
  }
  self.notifyPaintRendered();
  const targetSeq = self.firstTilesTargetSeq ?? null;
  const ackedSeq =
    typeof self.renderer?.getLatestAckedSeq === 'function'
      ? self.renderer.getLatestAckedSeq()
      : msg.frameSeq;
  const firstFrameSettled =
    pendingTerrain === 0 &&
    (targetSeq !== null ? ackedSeq >= targetSeq : effectivePending === 0);
  if (firstFrameSettled && self.firstTilesTimer !== null) {
    self.finishFirstTiles(false);
  }
  if (firstFrameSettled && self.hoverAfterFirstTiles) {
    const at = self.hoverAfterFirstTiles;
    self.hoverAfterFirstTiles = null;
    self.inspectAt(at.lon, at.lat);
  }
}

function onCapturedRgba(self: WorldStudioStore, msg: Reply<'capturedRgba'>): void {
  const pending = self.pendingCaptures.get(msg.requestId);
  if (!pending) return;
  self.pendingCaptures.delete(msg.requestId);
  pending.resolve({ width: msg.width, height: msg.height, rgba: msg.rgba });
}

function onTemplatePreviews(self: WorldStudioStore, msg: Reply<'templatePreviews'>): void {
  const pending = self.pendingTemplatePreviews.get(msg.requestId);
  if (!pending) return;
  self.pendingTemplatePreviews.delete(msg.requestId);
  pending.resolve({ width: msg.width, height: msg.height, rgba: msg.rgba });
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
