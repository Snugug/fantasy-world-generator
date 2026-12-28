import { hitTestWasm, renderTemplatePreviewBatchRgba } from '@fantasy-maps/worldgen';
import type { HitTestResult } from '../../lib/renderer/hit-types.js';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { editShownWorld, workerEditHost } from './edit-world.js';
import { buildWorld, isWorldBuildActive, openKeptWorld, setOnBuildIdle } from './open-kept-world.js';
import {
  handleAttachCanvas,
  handleRenderFrame,
  isFirstPaintPending,
  setOnFirstPaintComplete,
} from './renderer-host.js';
import {
  handleCaptureRgba,
  handleInvalidateRegion,
  handleInvalidateSettlement,
  handleResize,
  handleSetHighlightRing,
  handleSetLayerOpacity,
  handleSetLayerVisibility,
  handleSetPlanetRadiusMeters,
  handleSetStyle,
  handleSetVisibilityMask,
} from './renderer-host-controls.js';
import { handleRequestCityA11y } from './request-city-a11y.js';
import {
  beginWorldRequest,
  cityGeometryCache,
  currentState,
  editRevision,
  postError,
  resolveSettlementGeometry,
} from './world-state.js';

type RequestOf<T extends WorkerRequest['type']> = Extract<WorkerRequest, { type: T }>;

/** Acts on one request from the page. */
export function handleRequest(msg: WorkerRequest): void {
  switch (msg.type) {
    case 'attachCanvas':
      return handleAttachCanvas(msg);
    case 'renderFrame':
      return handleRenderFrame(msg);
    case 'resize':
      return handleResize(msg);
    case 'setStyle':
      return handleSetStyle(msg);
    case 'setLayerVisibility':
      return handleSetLayerVisibility(msg);
    case 'setVisibilityMask':
      return handleSetVisibilityMask(msg);
    case 'setLayerOpacity':
      return handleSetLayerOpacity(msg);
    case 'setPlanetRadiusMeters':
      return handleSetPlanetRadiusMeters(msg);
    case 'setHighlightRing':
      return handleSetHighlightRing(msg);
    case 'captureRgba':
      return handleCaptureRgba(msg);
    case 'hitTest':
      return handleHitTest(msg);
    case 'requestCityA11y':
      return handleRequestCityA11y(msg);
    case 'invalidateRegion':
      editRevision.now++;
      handleInvalidateRegion(msg);
      return;
    case 'invalidateSettlement': {
      editRevision.now++;
      cityGeometryCache.delete(msg.settlementId);
      const idx = currentState.now?.settlements.findIndex((s) => s.id === msg.settlementId) ?? -1;
      handleInvalidateSettlement(msg, idx);
      return;
    }
    case 'prewarmSettlement':
      return handlePrewarmSettlement(msg);
    case 'renderTemplatePreviews':
      return handleRenderTemplatePreviews(msg);
    case 'restore':
      return handleRestoreWorld(msg);
    case 'editInPlace':
      editShownWorld(msg, workerEditHost());
      return;
    case 'generate':
    case 'rescale':
    case 'recomputeClimate':
    case 'edit':
      beginWorldRequest(msg.requestId);
      cityGeometryCache.clear();
      openKeptWorld(msg.requestId, msg.cacheKey, msg.type, msg, () => buildWorld(msg));
      return;
  }
}

function handleRestoreWorld(msg: RequestOf<'restore'>): void {
  beginWorldRequest(msg.requestId);
  const { requestId, worldSeed, params, edits } = msg;
  openKeptWorld(requestId, msg.cacheKey, 'generate', { worldSeed, params, edits }, () => {
    const miss: WorkerResponse = { type: 'cacheMiss', requestId };
    self.postMessage(miss);
  });
}

function handleHitTest(msg: RequestOf<'hitTest'>): void {
  const state = currentState.now;
  const result = state
    ? (hitTestWasm(state, msg.lon, msg.lat, msg.zoom) as HitTestResult | null)
    : null;
  const response: WorkerResponse = { type: 'hitResult', requestId: msg.requestId, result };
  self.postMessage(response);
}

function handlePrewarmSettlement(msg: RequestOf<'prewarmSettlement'>): void {
  const state = currentState.now;
  if (!state) return;
  const settlement = state.settlements.find((s) => s.id === msg.settlementId);
  if (!settlement || settlement.realizedGeometry || cityGeometryCache.has(settlement.id)) return;
  resolveSettlementGeometry(state, settlement);
}

const deferredPreviewQueue: RequestOf<'renderTemplatePreviews'>[] = [];
let previewDrainScheduled = false;

function scheduleDeferredPreviewDrain(): void {
  if (previewDrainScheduled || deferredPreviewQueue.length === 0) return;
  if (isWorldBuildActive() || isFirstPaintPending()) return;
  previewDrainScheduled = true;
  setTimeout(() => {
    previewDrainScheduled = false;
    if (isWorldBuildActive() || isFirstPaintPending()) return;
    const next = deferredPreviewQueue.shift();
    if (!next) return;
    runRenderTemplatePreviews(next);
    if (deferredPreviewQueue.length > 0) scheduleDeferredPreviewDrain();
  }, 0);
}

setOnFirstPaintComplete(scheduleDeferredPreviewDrain);
setOnBuildIdle(scheduleDeferredPreviewDrain);

function runRenderTemplatePreviews(msg: RequestOf<'renderTemplatePreviews'>): void {
  try {
    const view = renderTemplatePreviewBatchRgba(
      msg.templates,
      msg.width,
      msg.height,
      msg.spec.seed,
      msg.spec,
      currentState.now,
    );
    // Copy out of shared WASM linear memory into an owned ArrayBuffer for zero-copy transfer.
    const rgba = new Uint8Array(view.byteLength);
    rgba.set(view);
    const response: WorkerResponse = {
      type: 'templatePreviews',
      requestId: msg.requestId,
      templates: msg.templates,
      width: msg.width,
      height: msg.height,
      rgba,
    };
    self.postMessage(response, { transfer: [rgba.buffer] });
  } catch (err) {
    postError(msg.requestId, err);
  }
}

function handleRenderTemplatePreviews(msg: RequestOf<'renderTemplatePreviews'>): void {
  if (isWorldBuildActive() || isFirstPaintPending()) {
    deferredPreviewQueue.push(msg);
    return;
  }
  runRenderTemplatePreviews(msg);
}
