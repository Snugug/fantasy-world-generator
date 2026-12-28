import type { WorldState } from '@fantasy-maps/core';
import { attachWorldToRendererWasm, getWasm, initWorldgen } from '@fantasy-maps/worldgen';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import {
  applyCachedEngineState,
  clearRenderTimers,
  createRendererHostState,
  MAX_RTT_TILES_PER_FRAME,
  type StudioWebGl2GpuEngine,
  syncCameraAndViewport,
} from './renderer-host-state.js';

/** Workers have `requestAnimationFrame` wherever an `OffscreenCanvas` draws; tests may not. */
const HAS_RAF = typeof requestAnimationFrame === 'function';
const RAF_FALLBACK_MS = 50;
const SITE_POLL_MS = 32;
/** The renderer's state, for `edit-world.ts`, which renames the attached world in place. */
export const host = createRendererHostState();

/** Marks WASM initialized (called by worker startup after top-level `await initWorldgen()`). */
export function markWasmReady(): void {
  host.wasmReady = true;
}

/** True while a newly attached world has not yet finished its framed first terrain paint. */
export function isFirstPaintPending(): boolean {
  return host.firstPaint !== null || host.pendingFirstOfWorld;
}

/** True while the renderer has a pending first paint, in-flight GPU frame, or scheduled draw. */
export function isRendererBusy(): boolean {
  return (
    isFirstPaintPending() ||
    host.inFlightFrame !== null ||
    host.rafId !== null ||
    host.continueTimer !== null
  );
}

/** Registers a callback invoked once the renderer becomes idle after completing a frame. */
export function setOnRendererIdle(cb: (() => void) | null): void {
  host.onRendererIdle = cb;
}

export function recordFrameSeq(seq?: number): void {
  if (seq !== undefined && seq > host.latestFrameSeq) host.latestFrameSeq = seq;
}

function finishFirstPaintIfReady(pendingTerrainTiles: number): void {
  if (host.firstPaint !== 'page-camera' || pendingTerrainTiles !== 0) return;
  host.firstPaint = null;
}

function notifyIdleIfReady(pendingTerrainTiles: number): void {
  if (pendingTerrainTiles === 0 && !isRendererBusy()) {
    host.onRendererIdle?.();
  }
}

export function scheduleRenderFrame(): void {
  if (host.rafId !== null) return;
  if (host.continueTimer !== null) {
    clearTimeout(host.continueTimer);
    host.continueTimer = null;
  }
  if (host.sitePollTimer !== null) {
    clearTimeout(host.sitePollTimer);
    host.sitePollTimer = null;
  }
  if (HAS_RAF) {
    host.rafId = requestAnimationFrame(() => {
      host.rafId = null;
      if (host.rafFallbackTimer !== null) {
        clearTimeout(host.rafFallbackTimer);
        host.rafFallbackTimer = null;
      }
      executeRenderFrame();
    });
    if (host.rafFallbackTimer === null) {
      host.rafFallbackTimer = setTimeout(() => {
        host.rafFallbackTimer = null;
        if (host.rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(host.rafId);
          host.rafId = null;
        }
        executeRenderFrame();
      }, RAF_FALLBACK_MS);
    }
  } else {
    executeRenderFrame();
  }
}

/**
 * Waits for background Rayon city/rural-site compilations to produce a ready scene before
 * scheduling another full WebGL2 draw, avoiding redundant GPU redraws that starve Rayon.
 */
function scheduleSitePoll(): void {
  if (host.rafId !== null || host.continueTimer !== null || host.sitePollTimer !== null) return;
  host.sitePollTimer = setTimeout(() => {
    host.sitePollTimer = null;
    if (!host.engine || !host.attachedState) return;
    const ready =
      typeof host.engine.has_ready_sites === 'function' ? host.engine.has_ready_sites() : true;
    if (ready) {
      scheduleRenderFrame();
    } else {
      scheduleSitePoll();
    }
  }, SITE_POLL_MS);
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

export function scheduleIfReady(): void {
  if (host.inFlightFrame !== null) host.dirtyWhileInFlight = true;
  if (host.engine && host.attachedState && host.lastCamera !== null && host.firstPaint !== 'stale-camera') {
    scheduleRenderFrame();
  }
}

function disposeEngine(): void {
  clearRenderTimers(host);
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
  // Wait for the page's framed `renderFrame(firstOfWorld: true)` instead of pre-rendering at the
  // previous world's stale camera (which can spawn wrong-zoom cities and clear `firstPaint`).
  // Only paint immediately if `firstOfWorld` already arrived before the engine/world attached.
  if (host.pendingFirstOfWorld && host.lastCamera !== null) {
    host.pendingFirstOfWorld = false;
    host.firstPaint = 'page-camera';
    syncCameraAndViewport(host, eng, host.lastCamera);
    executeRenderFrame();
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
  void initWorldgen()
    .then(() => {
      host.wasmReady = true;
      if (nonce === host.attachNonce) createEngineForCanvas(msg);
    })
    .catch((err) => {
      console.error('[world.worker] attachCanvas init failed:', err);
    });
}

export function attachWorldToRenderer(state: WorldState): void {
  clearRenderTimers(host);
  host.inFlightFrame = null;
  host.dirtyWhileInFlight = false;
  host.pendingFirstOfWorld = false;
  host.pendingWorld = { state };
  host.pendingHighlightRing = null;
  if (!host.engine) return;
  uploadWorldToEngine(host.engine, state);
}

function postFrameRendered(
  frameSeq: number,
  pendingTiles: number,
  pendingTerrainTiles: number,
  visibleSymbols?: Float32Array,
  symbolsFrameSeq?: number,
): void {
  const response: WorkerResponse =
    visibleSymbols !== undefined
      ? {
          type: 'frameRendered',
          frameSeq,
          pendingTiles,
          pendingTerrainTiles,
          visibleSymbols,
          ...(symbolsFrameSeq !== undefined ? { symbolsFrameSeq } : {}),
        }
      : { type: 'frameRendered', frameSeq, pendingTiles, pendingTerrainTiles };
  if (visibleSymbols && visibleSymbols.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [visibleSymbols.buffer]);
  } else {
    self.postMessage(response);
  }
}

/** Resolves an in-flight GPU frame if its fence has signaled; returns true when this tick is done. */
function settleInFlightFrame(): boolean {
  if (host.inFlightFrame === null || !host.engine) return false;
  if (!host.engine.poll_gpu_fence()) {
    scheduleRenderFrame();
    return true;
  }
  const finished = host.inFlightFrame;
  host.inFlightFrame = null;
  finishFirstPaintIfReady(finished.pendingTerrainTiles);
  if (!host.dirtyWhileInFlight && finished.pendingTiles === 0) {
    postFrameRendered(finished.frameSeq, 0, 0);
    notifyIdleIfReady(0);
    return true;
  }
  if (!host.dirtyWhileInFlight && finished.pendingTerrainTiles === 0 && finished.pendingTiles > 0) {
    postFrameRendered(finished.frameSeq, finished.pendingTiles, 0);
    scheduleSitePoll();
    notifyIdleIfReady(0);
    return true;
  }
  postFrameRendered(finished.frameSeq, Math.max(1, finished.pendingTiles), finished.pendingTerrainTiles);
  return false;
}

function executeRenderFrame(): void {
  clearRenderTimers(host);
  if (!host.engine || !host.attachedState) return;
  if (settleInFlightFrame()) return;
  host.dirtyWhileInFlight = false;
  const frameSeq = host.latestFrameSeq;
  const frameStart = performance.now();
  const tileBudget = host.firstPaint === 'page-camera' ? 0 : MAX_RTT_TILES_PER_FRAME;
  // Terrain tiles still to draw plus towns still to prepare, as the engine counts them.
  const pendingTiles = host.engine.render_frame(tileBudget);
  const pendingTerrainTiles =
    typeof host.engine.pending_terrain_tiles === 'function'
      ? host.engine.pending_terrain_tiles()
      : pendingTiles;
  const renderMs = performance.now() - frameStart;
  host.lastRenderMs = renderMs;
  const visibleSymbols = host.engine.visible_symbols_snapshot();
  const signaled = !HAS_RAF || host.engine.poll_gpu_fence();
  if (signaled && !host.dirtyWhileInFlight) {
    finishFirstPaintIfReady(pendingTerrainTiles);
    postFrameRendered(frameSeq, pendingTiles, pendingTerrainTiles, visibleSymbols, frameSeq);
    if (pendingTerrainTiles > 0) scheduleContinuationFrame(renderMs);
    else {
      if (pendingTiles > 0) scheduleSitePoll();
      notifyIdleIfReady(0);
    }
  } else {
    // Deliver CPU-culled visibleSymbols immediately so hover/click picking never goes stale,
    // while keeping frameSeq unacknowledged (`0`) until the GPU fence signals completion.
    postFrameRendered(
      0,
      Math.max(1, pendingTiles),
      Math.max(1, pendingTerrainTiles),
      visibleSymbols,
      frameSeq,
    );
    host.inFlightFrame = { frameSeq, pendingTiles, pendingTerrainTiles };
    scheduleRenderFrame();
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
  if (!host.engine || !host.attachedState) {
    if (msg.firstOfWorld === true) host.pendingFirstOfWorld = true;
    return;
  }
  const firstOfWorld = msg.firstOfWorld === true && host.firstPaint !== null;
  if (firstOfWorld) {
    host.firstPaint = 'page-camera';
    host.pendingFirstOfWorld = false;
  }
  syncCameraAndViewport(host, host.engine, host.lastCamera);
  // A new world's first frame is painted now, not on the next animation frame: whatever else the
  // page has asked for by then (what lies under the cursor) would otherwise be answered first.
  if (firstOfWorld) {
    // A frame of the camera before this world may still be with the GPU: this one does not wait on it.
    if (host.inFlightFrame !== null) {
      postFrameRendered(
        host.inFlightFrame.frameSeq,
        Math.max(1, host.inFlightFrame.pendingTiles),
        host.inFlightFrame.pendingTerrainTiles,
      );
      host.inFlightFrame = null;
    }
    executeRenderFrame();
  } else scheduleRenderFrame();
}
