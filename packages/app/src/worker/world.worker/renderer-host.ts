import type { WorldState } from '@fantasy-maps/core';
import {
  attachWorldToRendererWasm,
  getWasm,
  initWorldgen,
} from '@fantasy-maps/worldgen';
import { STUDIO_LAYER_INDEX } from '../../lib/renderer/layer-mask.js';
import { packGlyphMetricsForWasm, type SdfGlyphAtlas } from '../../lib/renderer/sdf-glyph-atlas.js';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';

type BaseWebGl2GpuEngine = ReturnType<
  ReturnType<typeof getWasm>['BakeoffWebGl2GpuEngine']['new_context']
>;

interface StudioWebGl2GpuEngine extends BaseWebGl2GpuEngine {
  set_layer_visibility(layer_id: string, visible: boolean): void;
  set_visibility_mask(lo: number, hi: number): void;
  set_planet_radius_meters(radius_m: number): void;
  set_highlight_ring(lon_lat_flat: Float64Array | number[]): void;
  resize(width_px: number, height_px: number, dpr: number): void;
  visible_symbols_snapshot(): Float32Array;
}

interface CameraSnapshot {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
}

interface ViewportSnapshot {
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
}

const MAX_RTT_TILES_PER_FRAME = 4;
const EMPTY_RING = new Float64Array(0);

let engine: StudioWebGl2GpuEngine | null = null;
let attachedState: WorldState | null = null;
let pendingWorld: { state: WorldState; glyphAtlas: SdfGlyphAtlas } | null = null;
let currentStyleId = 'cartographic';
let currentMaskLo: number | null = null;
let currentMaskHi: number | null = null;
const pendingLayerOverrides = new Map<string, boolean>();
let pendingPlanetRadiusMeters: number | null = null;
let pendingHighlightRing: Float64Array | null = null;
let lastCamera: CameraSnapshot | null = null;
let lastViewport: ViewportSnapshot | null = null;
let rafId: number | null = null;
let attachNonce = 0;
let wasmReady = false;

function clearRetryTimer(): void {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function scheduleRenderFrame(): void {
  if (rafId !== null) return;
  if (typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(() => {
      rafId = null;
      executeRenderFrame();
    });
  } else {
    executeRenderFrame();
  }
}

function disposeEngine(): void {
  clearRetryTimer();
  if (engine) {
    engine.dispose();
    engine.free();
    engine = null;
  }
  attachedState = null;
}

function updateCachedMaskBit(layerId: string, visible: boolean): void {
  if (currentMaskLo === null || currentMaskHi === null) return;
  const idx = STUDIO_LAYER_INDEX.get(layerId);
  if (idx === undefined) return;
  if (idx < 32) {
    const bit = 1 << idx;
    currentMaskLo = (visible ? currentMaskLo | bit : currentMaskLo & ~bit) >>> 0;
  } else {
    const bit = 1 << (idx - 32);
    currentMaskHi = (visible ? currentMaskHi | bit : currentMaskHi & ~bit) >>> 0;
  }
}

function applyCachedEngineState(eng: StudioWebGl2GpuEngine, state?: WorldState): void {
  const radius = pendingPlanetRadiusMeters ?? state?.meta.planetRadiusMeters;
  if (radius !== undefined && Number.isFinite(radius) && radius > 1) {
    eng.set_planet_radius_meters(radius);
  }
  eng.set_style(currentStyleId);
  if (currentMaskLo !== null && currentMaskHi !== null) {
    eng.set_visibility_mask(currentMaskLo, currentMaskHi);
  }
  for (const [layerId, visible] of pendingLayerOverrides) {
    eng.set_layer_visibility(layerId, visible);
  }
  pendingLayerOverrides.clear();
  if (pendingHighlightRing !== null) {
    eng.set_highlight_ring(pendingHighlightRing);
  }
}

function uploadWorldToEngine(
  eng: StudioWebGl2GpuEngine,
  state: WorldState,
  glyphAtlas: SdfGlyphAtlas,
): void {
  const packed = packGlyphMetricsForWasm(glyphAtlas);
  attachWorldToRendererWasm(
    state,
    eng,
    packed,
    glyphAtlas.alphaTexels,
    glyphAtlas.width,
    glyphAtlas.height,
  );
  attachedState = state;
  applyCachedEngineState(eng, state);
  if (lastCamera !== null) {
    syncCameraAndViewport(eng, lastCamera);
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
  ) as StudioWebGl2GpuEngine;
  engine = eng;
  applyCachedEngineState(eng);
  if (pendingWorld !== null) {
    uploadWorldToEngine(eng, pendingWorld.state, pendingWorld.glyphAtlas);
  }
}

export function handleAttachCanvas(msg: Extract<WorkerRequest, { type: 'attachCanvas' }>): void {
  const nonce = ++attachNonce;
  currentStyleId = msg.styleId;
  currentMaskLo = msg.visibilityMaskLo >>> 0;
  currentMaskHi = msg.visibilityMaskHi >>> 0;
  lastViewport = { widthCssPx: msg.widthCssPx, heightCssPx: msg.heightCssPx, dpr: msg.dpr };
  if (wasmReady) {
    createEngineForCanvas(msg);
    return;
  }
  void initWorldgen().then(() => {
    wasmReady = true;
    if (nonce === attachNonce) createEngineForCanvas(msg);
  });
}

export function attachWorldToRenderer(state: WorldState, glyphAtlas: SdfGlyphAtlas): void {
  clearRetryTimer();
  pendingWorld = { state, glyphAtlas };
  pendingHighlightRing = null;
  if (!engine) return;
  uploadWorldToEngine(engine, state, glyphAtlas);
}

function syncCameraAndViewport(eng: StudioWebGl2GpuEngine, cam: CameraSnapshot): void {
  if (
    !lastViewport ||
    lastViewport.widthCssPx !== cam.widthCssPx ||
    lastViewport.heightCssPx !== cam.heightCssPx ||
    lastViewport.dpr !== cam.dpr
  ) {
    lastViewport = { widthCssPx: cam.widthCssPx, heightCssPx: cam.heightCssPx, dpr: cam.dpr };
    eng.resize(cam.widthCssPx, cam.heightCssPx, cam.dpr);
  }
  eng.set_camera(cam.centerLon, cam.centerLat, cam.zoom);
}

function postFrameRendered(pendingTiles: number, visibleSymbols: Float32Array): void {
  const response: WorkerResponse = { type: 'frameRendered', pendingTiles, visibleSymbols };
  if (visibleSymbols.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [visibleSymbols.buffer]);
  } else {
    self.postMessage(response);
  }
}

function executeRenderFrame(): void {
  clearRetryTimer();
  if (!engine || !attachedState) return;
  const pendingFromFrame = engine.render_frame(
    performance.now(),
    MAX_RTT_TILES_PER_FRAME,
    false,
    false,
  );
  const stats = JSON.parse(engine.stats_json()) as { pendingTiles?: number };
  const pendingTiles = Math.max(pendingFromFrame, stats.pendingTiles ?? 0);
  const visibleSymbols = engine.visible_symbols_snapshot();
  postFrameRendered(pendingTiles, visibleSymbols);
  if (pendingTiles > 0) {
    scheduleRenderFrame();
  }
}

export function handleRenderFrame(msg: Extract<WorkerRequest, { type: 'renderFrame' }>): void {
  lastCamera = {
    centerLon: msg.centerLon,
    centerLat: msg.centerLat,
    zoom: msg.zoom,
    widthCssPx: msg.widthCssPx,
    heightCssPx: msg.heightCssPx,
    dpr: msg.dpr,
  };
  if (!engine || !attachedState) return;
  syncCameraAndViewport(engine, lastCamera);
  scheduleRenderFrame();
}

export function handleResize(msg: Extract<WorkerRequest, { type: 'resize' }>): void {
  lastViewport = { widthCssPx: msg.widthCssPx, heightCssPx: msg.heightCssPx, dpr: msg.dpr };
  if (lastCamera) {
    lastCamera.widthCssPx = msg.widthCssPx;
    lastCamera.heightCssPx = msg.heightCssPx;
    lastCamera.dpr = msg.dpr;
  }
  engine?.resize(msg.widthCssPx, msg.heightCssPx, msg.dpr);
}

export function handleSetStyle(msg: Extract<WorkerRequest, { type: 'setStyle' }>): void {
  currentStyleId = msg.styleId;
  currentMaskLo = msg.visibilityMaskLo >>> 0;
  currentMaskHi = msg.visibilityMaskHi >>> 0;
  pendingLayerOverrides.clear();
  if (!engine) return;
  engine.set_style(msg.styleId);
  engine.set_visibility_mask(currentMaskLo, currentMaskHi);
}

export function handleSetLayerVisibility(
  msg: Extract<WorkerRequest, { type: 'setLayerVisibility' }>,
): void {
  updateCachedMaskBit(msg.layerId, msg.visible);
  if (engine) {
    engine.set_layer_visibility(msg.layerId, msg.visible);
  } else {
    pendingLayerOverrides.set(msg.layerId, msg.visible);
  }
}

export function handleSetVisibilityMask(
  msg: Extract<WorkerRequest, { type: 'setVisibilityMask' }>,
): void {
  currentMaskLo = msg.lo >>> 0;
  currentMaskHi = msg.hi >>> 0;
  pendingLayerOverrides.clear();
  engine?.set_visibility_mask(currentMaskLo, currentMaskHi);
}

export function handleSetPlanetRadiusMeters(
  msg: Extract<WorkerRequest, { type: 'setPlanetRadiusMeters' }>,
): void {
  pendingPlanetRadiusMeters = msg.radiusMeters;
  engine?.set_planet_radius_meters(msg.radiusMeters);
}

export function handleSetHighlightRing(
  msg: Extract<WorkerRequest, { type: 'setHighlightRing' }>,
): void {
  pendingHighlightRing = msg.coords;
  engine?.set_highlight_ring(msg.coords ?? EMPTY_RING);
}

export function handleCaptureRgba(msg: Extract<WorkerRequest, { type: 'captureRgba' }>): void {
  if (!engine || !attachedState) {
    const err: WorkerResponse = {
      type: 'error',
      requestId: msg.requestId,
      message: 'Renderer not ready for capture',
    };
    self.postMessage(err);
    return;
  }
  const rgba = engine.capture_rgba();
  const dims = engine.capture_dims();
  const response: WorkerResponse = {
    type: 'capturedRgba',
    requestId: msg.requestId,
    width: dims[0] ?? 0,
    height: dims[1] ?? 0,
    rgba,
  };
  if (rgba.buffer instanceof ArrayBuffer) {
    self.postMessage(response, [rgba.buffer]);
  } else {
    self.postMessage(response);
  }
}
