import type { WorldState } from '@fantasy-maps/core';
import { attachWorldToRendererWasm, getWasm, initWorldgen } from '@fantasy-maps/worldgen';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import {
  applyCachedEngineState,
  createRendererHostState,
  MAX_RTT_TILES_PER_FRAME,
  type StudioWebGl2GpuEngine,
  syncCameraAndViewport,
  updateCachedMaskBit,
} from './renderer-host-state.js';

const EMPTY_RING = new Float64Array(0);
/** Workers have `requestAnimationFrame` wherever an `OffscreenCanvas` draws; tests may not. */
const HAS_RAF = typeof requestAnimationFrame === 'function';
/** The renderer's state, for `edit-world.ts`, which renames the attached world in place. */
export const host = createRendererHostState();

function recordFrameSeq(seq?: number): void {
  if (seq !== undefined && seq > host.latestFrameSeq) host.latestFrameSeq = seq;
}

function clearRetryTimer(): void {
  if (host.rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(host.rafId);
    host.rafId = null;
  }
  if (host.continueTimer !== null) {
    clearTimeout(host.continueTimer);
    host.continueTimer = null;
  }
}

export function scheduleRenderFrame(): void {
  if (host.rafId !== null) return;
  if (host.continueTimer !== null) {
    clearTimeout(host.continueTimer);
    host.continueTimer = null;
  }
  if (HAS_RAF) {
    host.rafId = requestAnimationFrame(() => {
      host.rafId = null;
      executeRenderFrame();
    });
  } else {
    executeRenderFrame();
  }
}

/**
 * Yields to the worker's macrotask queue before continuing background RTT tile work after a slow
 * frame (>16 ms, e.g. software WebGL2) so queued `hitTest` / input messages are never starved.
 */
function scheduleContinuationFrame(lastRenderMs: number): void {
  if (lastRenderMs <= 16) {
    scheduleRenderFrame();
    return;
  }
  if (host.rafId !== null || host.continueTimer !== null) return;
  host.continueTimer = setTimeout(() => {
    host.continueTimer = null;
    scheduleRenderFrame();
  }, 0);
}

function scheduleIfReady(): void {
  if (host.inFlightFrame !== null) host.dirtyWhileInFlight = true;
  if (host.engine && host.attachedState && host.lastCamera !== null) scheduleRenderFrame();
}

function disposeEngine(): void {
  clearRetryTimer();
  host.inFlightFrame = null;
  host.dirtyWhileInFlight = false;
  if (host.engine) {
    host.engine.dispose();
    host.engine.free();
    host.engine = null;
  }
  host.attachedState = null;
}

function uploadWorldToEngine(eng: StudioWebGl2GpuEngine, state: WorldState): void {
  attachWorldToRendererWasm(state, eng);
  host.attachedState = state;
  host.firstPaint = 'stale-camera';
  applyCachedEngineState(host, eng, state);
  if (host.lastCamera !== null) {
    syncCameraAndViewport(host, eng, host.lastCamera);
    scheduleRenderFrame();
  }
}

function createEngineForCanvas(msg: Extract<WorkerRequest, { type: 'attachCanvas' }>): void {
  disposeEngine();
  const eng = getWasm().BakeoffWebGl2GpuEngine.new_context(
    msg.canvas,
    msg.widthCssPx,
    msg.heightCssPx,
    msg.dpr,
    msg.styleId,
  );
  host.engine = eng;
  applyCachedEngineState(host, eng);
  if (host.pendingWorld !== null) {
    uploadWorldToEngine(eng, host.pendingWorld.state);
  }
}

export function handleAttachCanvas(msg: Extract<WorkerRequest, { type: 'attachCanvas' }>): void {
  const nonce = ++host.attachNonce;
  host.currentStyleId = msg.styleId;
  host.currentMaskLo = msg.visibilityMaskLo >>> 0;
  host.currentMaskHi = msg.visibilityMaskHi >>> 0;
  host.lastViewport = { widthCssPx: msg.widthCssPx, heightCssPx: msg.heightCssPx, dpr: msg.dpr };
  if (host.wasmReady) {
    createEngineForCanvas(msg);
    return;
  }
  void initWorldgen().then(() => {
    host.wasmReady = true;
    if (nonce === host.attachNonce) createEngineForCanvas(msg);
  });
}

export function attachWorldToRenderer(state: WorldState): void {
  clearRetryTimer();
  host.inFlightFrame = null;
  host.dirtyWhileInFlight = false;
  host.pendingWorld = { state };
  host.pendingHighlightRing = null;
  if (!host.engine) return;
  uploadWorldToEngine(host.engine, state);
}

function postFrameRendered(
  frameSeq: number,
  pendingTiles: number,
  visibleSymbols?: Float32Array,
): void {
  const response: WorkerResponse =
    visibleSymbols !== undefined
      ? { type: 'frameRendered', frameSeq, pendingTiles, visibleSymbols }
      : { type: 'frameRendered', frameSeq, pendingTiles };
  if (visibleSymbols && visibleSymbols.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [visibleSymbols.buffer]);
  } else {
    self.postMessage(response);
  }
}

function executeRenderFrame(): void {
  clearRetryTimer();
  if (!host.engine || !host.attachedState) return;
  if (host.inFlightFrame !== null) {
    if (!host.engine.poll_gpu_fence()) {
      scheduleContinuationFrame(host.lastRenderMs);
      return;
    }
    const finished = host.inFlightFrame;
    host.inFlightFrame = null;
    if (!host.dirtyWhileInFlight && finished.pendingTiles === 0) {
      postFrameRendered(finished.frameSeq, 0);
      return;
    }
    postFrameRendered(finished.frameSeq, Math.max(1, finished.pendingTiles));
  }
  host.dirtyWhileInFlight = false;
  const frameSeq = host.latestFrameSeq;
  const frameStart = performance.now();
  const tileBudget = host.firstPaint === 'page-camera' ? 0 : MAX_RTT_TILES_PER_FRAME;
  // Terrain tiles still to draw plus towns still to prepare, as the engine counts them.
  const pendingTiles = host.engine.render_frame(tileBudget);
  const renderMs = performance.now() - frameStart;
  host.lastRenderMs = renderMs;
  if (pendingTiles === 0) host.firstPaint = null;
  const visibleSymbols = host.engine.visible_symbols_snapshot();
  const signaled = !HAS_RAF || host.engine.poll_gpu_fence();
  if (signaled && !host.dirtyWhileInFlight) {
    postFrameRendered(frameSeq, pendingTiles, visibleSymbols);
    if (pendingTiles > 0) scheduleContinuationFrame(renderMs);
  } else {
    // Deliver CPU-culled visibleSymbols immediately so hover/click picking never goes stale,
    // while keeping frameSeq unacknowledged (`0`) until the GPU fence signals completion.
    postFrameRendered(0, Math.max(1, pendingTiles), visibleSymbols);
    host.inFlightFrame = { frameSeq, pendingTiles };
    scheduleContinuationFrame(renderMs);
  }
}

export function handleRenderFrame(msg: Extract<WorkerRequest, { type: 'renderFrame' }>): void {
  recordFrameSeq(msg.frameSeq);
  host.lastCamera = {
    centerLon: msg.centerLon,
    centerLat: msg.centerLat,
    zoom: msg.zoom,
    widthCssPx: msg.widthCssPx,
    heightCssPx: msg.heightCssPx,
    dpr: msg.dpr,
  };
  if (host.inFlightFrame !== null) host.dirtyWhileInFlight = true;
  if (!host.engine || !host.attachedState) return;
  const firstOfWorld = msg.firstOfWorld === true && host.firstPaint === 'stale-camera';
  if (firstOfWorld) host.firstPaint = 'page-camera';
  syncCameraAndViewport(host, host.engine, host.lastCamera);
  // A new world's first frame is painted now, not on the next animation frame: whatever else the
  // page has asked for by then (what lies under the cursor) would otherwise be answered first.
  if (firstOfWorld) {
    // A frame of the camera before this world may still be with the GPU: this one does not wait on it.
    if (host.inFlightFrame !== null) {
      postFrameRendered(host.inFlightFrame.frameSeq, Math.max(1, host.inFlightFrame.pendingTiles));
      host.inFlightFrame = null;
    }
    executeRenderFrame();
  } else scheduleRenderFrame();
}

export function handleResize(msg: Extract<WorkerRequest, { type: 'resize' }>): void {
  recordFrameSeq(msg.frameSeq);
  host.lastViewport = { widthCssPx: msg.widthCssPx, heightCssPx: msg.heightCssPx, dpr: msg.dpr };
  if (host.lastCamera) {
    host.lastCamera.widthCssPx = msg.widthCssPx;
    host.lastCamera.heightCssPx = msg.heightCssPx;
    host.lastCamera.dpr = msg.dpr;
  }
  host.engine?.resize(msg.widthCssPx, msg.heightCssPx, msg.dpr);
  scheduleIfReady();
}

export function handleSetStyle(msg: Extract<WorkerRequest, { type: 'setStyle' }>): void {
  recordFrameSeq(msg.frameSeq);
  host.currentStyleId = msg.styleId;
  host.currentMaskLo = msg.visibilityMaskLo >>> 0;
  host.currentMaskHi = msg.visibilityMaskHi >>> 0;
  host.pendingLayerOverrides.clear();
  host.pendingLayerOpacities.clear();
  if (!host.engine) return;
  host.engine.set_style(msg.styleId);
  host.engine.set_visibility_mask(host.currentMaskLo, host.currentMaskHi);
  scheduleIfReady();
}

export function handleSetLayerVisibility(
  msg: Extract<WorkerRequest, { type: 'setLayerVisibility' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  updateCachedMaskBit(host, msg.layerId, msg.visible);
  if (host.engine) {
    host.engine.set_layer_visibility(msg.layerId, msg.visible);
    scheduleIfReady();
  } else {
    host.pendingLayerOverrides.set(msg.layerId, msg.visible);
  }
}

export function handleSetVisibilityMask(
  msg: Extract<WorkerRequest, { type: 'setVisibilityMask' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.currentMaskLo = msg.lo >>> 0;
  host.currentMaskHi = msg.hi >>> 0;
  host.pendingLayerOverrides.clear();
  if (!host.engine) return;
  host.engine.set_visibility_mask(host.currentMaskLo, host.currentMaskHi);
  scheduleIfReady();
}

export function handleSetLayerOpacity(
  msg: Extract<WorkerRequest, { type: 'setLayerOpacity' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.pendingLayerOpacities.set(msg.layerId, msg.opacity);
  if (!host.engine) return;
  host.engine.set_layer_opacity(msg.layerId, msg.opacity);
  scheduleIfReady();
}

export function handleSetPlanetRadiusMeters(
  msg: Extract<WorkerRequest, { type: 'setPlanetRadiusMeters' }>,
): void {
  host.pendingPlanetRadiusMeters = msg.radiusMeters;
  host.engine?.set_planet_radius_meters(msg.radiusMeters);
}

export function handleSetHighlightRing(
  msg: Extract<WorkerRequest, { type: 'setHighlightRing' }>,
): void {
  recordFrameSeq(msg.frameSeq);
  host.pendingHighlightRing = msg.coords;
  if (!host.engine) return;
  host.engine.set_highlight_ring(msg.coords ?? EMPTY_RING);
  scheduleIfReady();
}

export function handleInvalidateRegion(
  msg: Extract<WorkerRequest, { type: 'invalidateRegion' }>,
): void {
  if (!host.engine || !host.attachedState) return;
  const { minLon, minLat, maxLon, maxLat } = msg.bounds;
  host.engine.invalidate_region(minLon, minLat, maxLon, maxLat);
  scheduleIfReady();
}

export function handleInvalidateSettlement(
  msg: Extract<WorkerRequest, { type: 'invalidateSettlement' }>,
  settlementIdx: number,
): void {
  if (!host.engine || !host.attachedState) return;
  if (settlementIdx >= 0) host.engine.invalidate_settlement(settlementIdx);
  if (msg.bounds) {
    const { minLon, minLat, maxLon, maxLat } = msg.bounds;
    host.engine.invalidate_region(minLon, minLat, maxLon, maxLat);
  }
  scheduleIfReady();
}

export function handleCaptureRgba(msg: Extract<WorkerRequest, { type: 'captureRgba' }>): void {
  if (!host.engine || !host.attachedState) {
    const err: WorkerResponse = {
      type: 'error',
      requestId: msg.requestId,
      message: 'Renderer not ready for capture',
    };
    self.postMessage(err);
    return;
  }
  const { width, height, rgba } = host.engine.capture_rgba();
  const response: WorkerResponse = {
    type: 'capturedRgba',
    requestId: msg.requestId,
    width,
    height,
    rgba,
  };
  if (rgba.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [rgba.buffer]);
  } else {
    self.postMessage(response);
  }
}
