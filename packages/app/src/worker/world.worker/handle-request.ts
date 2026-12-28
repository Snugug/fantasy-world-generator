import { hitTestWasm, renderTemplatePreviewBatchRgba } from '@fantasy-maps/worldgen';
import type { HitTestResult } from '../../lib/renderer/hit-types.js';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { editShownWorld, workerEditHost } from './edit-world.js';
import { buildWorld, isWorldBuildActive, openKeptWorld, setOnBuildIdle } from './open-kept-world.js';
import {
  handleAttachCanvas,
  handleRenderFrame,
  isRendererBusy,
  setOnRendererIdle,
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

function handleRendererRequest(msg: WorkerRequest): boolean {
  switch (msg.type) {
    case 'attachCanvas':
      handleAttachCanvas(msg);
      return true;
    case 'renderFrame':
      noteRenderActivity();
      handleRenderFrame(msg);
      return true;
    case 'resize':
      noteRenderActivity();
      handleResize(msg);
      return true;
    case 'setStyle':
      noteRenderActivity();
      handleSetStyle(msg);
      return true;
    case 'setLayerVisibility':
      noteRenderActivity();
      handleSetLayerVisibility(msg);
      return true;
    case 'setVisibilityMask':
      noteRenderActivity();
      handleSetVisibilityMask(msg);
      return true;
    case 'setLayerOpacity':
      noteRenderActivity();
      handleSetLayerOpacity(msg);
      return true;
    case 'setPlanetRadiusMeters':
      handleSetPlanetRadiusMeters(msg);
      return true;
    case 'setHighlightRing':
      noteRenderActivity();
      handleSetHighlightRing(msg);
      return true;
    case 'captureRgba':
      handleCaptureRgba(msg);
      return true;
    default:
      return false;
  }
}

/** Acts on one request from the page. */
export function handleRequest(msg: WorkerRequest): void {
  if (handleRendererRequest(msg)) return;
  switch (msg.type) {
    case 'hitTest':
      noteRenderActivity();
      return handleHitTest(msg);
    case 'requestCityA11y':
      noteRenderActivity();
      return handleRequestCityA11y(msg);
    case 'invalidateRegion':
      noteRenderActivity();
      editRevision.now++;
      handleInvalidateRegion(msg);
      return;
    case 'invalidateSettlement': {
      noteRenderActivity();
      editRevision.now++;
      cityGeometryCache.delete(msg.settlementId);
      const idx = currentState.now?.settlements.findIndex((s) => s.id === msg.settlementId) ?? -1;
      handleInvalidateSettlement(msg, idx);
      return;
    }
    case 'prewarmSettlement':
      noteRenderActivity();
      return handlePrewarmSettlement(msg);
    case 'renderTemplatePreviews':
      return handleRenderTemplatePreviews(msg);
    case 'restore':
      return handleRestoreWorld(msg);
    case 'editInPlace':
      noteRenderActivity();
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

const IDLE_PREVIEW_QUIET_MS = 1500;

interface PendingPreviewJob {
  msg: RequestOf<'renderTemplatePreviews'>;
  nextIndex: number;
  rgba: Uint8Array | null;
}

const deferredPreviewQueue: PendingPreviewJob[] = [];
let previewDrainTimer: ReturnType<typeof setTimeout> | null = null;
let lastRenderActivityMs = 0;

function noteRenderActivity(): void {
  lastRenderActivityMs = Date.now();
}

function previewWaitDelayMs(job: PendingPreviewJob): number {
  if (job.msg.priority !== 'idle') return 0;
  const elapsed = Math.max(0, Date.now() - lastRenderActivityMs);
  return Math.max(0, IDLE_PREVIEW_QUIET_MS - elapsed);
}

function scheduleDeferredPreviewDrain(): void {
  if (previewDrainTimer !== null || deferredPreviewQueue.length === 0) return;
  if (isWorldBuildActive() || isRendererBusy()) return;
  const delay = previewWaitDelayMs(deferredPreviewQueue[0]!);
  previewDrainTimer = setTimeout(() => {
    previewDrainTimer = null;
    drainNextPreviewStep();
  }, delay);
}

function drainNextPreviewStep(): void {
  if (deferredPreviewQueue.length === 0) return;
  if (isWorldBuildActive() || isRendererBusy()) return;
  const job = deferredPreviewQueue[0]!;
  const delay = previewWaitDelayMs(job);
  if (delay > 0) {
    scheduleDeferredPreviewDrain();
    return;
  }
  if (job.msg.priority === 'idle' && job.msg.templates.length > 1) {
    runIdlePreviewSlice(job);
  } else {
    deferredPreviewQueue.shift();
    runRenderTemplatePreviews(job.msg);
  }
  if (deferredPreviewQueue.length > 0) scheduleDeferredPreviewDrain();
}

function runIdlePreviewSlice(job: PendingPreviewJob): void {
  const { msg } = job;
  const frameBytes = msg.width * msg.height * 4;
  try {
    job.rgba ??= new Uint8Array(frameBytes * msg.templates.length);
    const tpl = msg.templates[job.nextIndex]!;
    const view = renderTemplatePreviewBatchRgba(
      [tpl],
      msg.width,
      msg.height,
      msg.spec.seed,
      msg.spec,
      currentState.now,
    );
    job.rgba.set(view, job.nextIndex * frameBytes);
    job.nextIndex++;
    if (job.nextIndex >= msg.templates.length) {
      deferredPreviewQueue.shift();
      const rgba = job.rgba;
      const response: WorkerResponse = {
        type: 'templatePreviews',
        requestId: msg.requestId,
        templates: msg.templates,
        width: msg.width,
        height: msg.height,
        rgba,
      };
      self.postMessage(response, { transfer: [rgba.buffer] });
    }
  } catch (err) {
    deferredPreviewQueue.shift();
    postError(msg.requestId, err);
  }
}

setOnRendererIdle(scheduleDeferredPreviewDrain);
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
  const job: PendingPreviewJob = { msg, nextIndex: 0, rgba: null };
  if (
    isWorldBuildActive() ||
    isRendererBusy() ||
    deferredPreviewQueue.length > 0 ||
    previewWaitDelayMs(job) > 0 ||
    (msg.priority === 'idle' && msg.templates.length > 1)
  ) {
    deferredPreviewQueue.push(job);
    scheduleDeferredPreviewDrain();
    return;
  }
  runRenderTemplatePreviews(msg);
}
