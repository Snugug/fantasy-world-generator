import type { WorldState } from '@fantasy-maps/core';
import type { getWasm } from '@fantasy-maps/worldgen';
import { STUDIO_LAYER_INDEX } from '../../lib/renderer/layer-mask.js';

/** The renderer engine, exactly as the generated WASM bindings declare it. */
export type StudioWebGl2GpuEngine = ReturnType<
  ReturnType<typeof getWasm>['BakeoffWebGl2GpuEngine']['new_context']
>;

export interface InFlightGpuFrame {
  frameSeq: number;
  pendingTiles: number;
  pendingTerrainTiles: number;
}

export interface CameraSnapshot {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
}

export interface ViewportSnapshot {
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
}

export interface RendererHostState {
  engine: StudioWebGl2GpuEngine | null;
  attachedState: WorldState | null;
  pendingWorld: { state: WorldState } | null;
  currentStyleId: string;
  currentMaskLo: number | null;
  currentMaskHi: number | null;
  pendingLayerOverrides: Map<string, boolean>;
  pendingLayerOpacities: Map<string, number>;
  pendingPlanetRadiusMeters: number | null;
  pendingHighlightRing: Float64Array | null;
  lastCamera: CameraSnapshot | null;
  lastViewport: ViewportSnapshot | null;
  latestFrameSeq: number;
  inFlightFrame: InFlightGpuFrame | null;
  dirtyWhileInFlight: boolean;
  rafId: number | null;
  continueTimer: ReturnType<typeof setTimeout> | null;
  fenceFallbackTimer: ReturnType<typeof setTimeout> | null;
  sitePollTimer: ReturnType<typeof setTimeout> | null;
  lastRenderMs: number;
  /**
   * Set while a newly attached world has not yet been drawn whole: `'stale-camera'` until the
   * page frames it, then `'page-camera'`, when every missing terrain tile is drawn in one frame
   * (the loading screen still covers the map, so there is no interaction to keep smooth).
   */
  firstPaint: 'stale-camera' | 'page-camera' | null;
  /** True when the page sent `renderFrame(firstOfWorld: true)` before engine/world finished attaching. */
  pendingFirstOfWorld: boolean;
  /** Invoked when a newly attached world finishes its initial framed terrain draw. */
  onFirstPaintComplete: (() => void) | null;
  attachNonce: number;
  wasmReady: boolean;
}

export function createRendererHostState(): RendererHostState {
  return {
    engine: null,
    attachedState: null,
    pendingWorld: null,
    currentStyleId: 'clean-atlas',
    currentMaskLo: null,
    currentMaskHi: null,
    pendingLayerOverrides: new Map(),
    pendingLayerOpacities: new Map(),
    pendingPlanetRadiusMeters: null,
    pendingHighlightRing: null,
    lastCamera: null,
    lastViewport: null,
    latestFrameSeq: 0,
    inFlightFrame: null,
    dirtyWhileInFlight: false,
    rafId: null,
    continueTimer: null,
    fenceFallbackTimer: null,
    sitePollTimer: null,
    lastRenderMs: 0,
    firstPaint: null,
    pendingFirstOfWorld: false,
    onFirstPaintComplete: null,
    attachNonce: 0,
    wasmReady: false,
  };
}

export function clearRenderTimers(state: RendererHostState): void {
  if (state.rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  if (state.continueTimer !== null) {
    clearTimeout(state.continueTimer);
    state.continueTimer = null;
  }
  if (state.fenceFallbackTimer !== null) {
    clearTimeout(state.fenceFallbackTimer);
    state.fenceFallbackTimer = null;
  }
  if (state.sitePollTimer !== null) {
    clearTimeout(state.sitePollTimer);
    state.sitePollTimer = null;
  }
}

export const MAX_RTT_TILES_PER_FRAME = 4;

export function updateCachedMaskBit(
  state: RendererHostState,
  layerId: string,
  visible: boolean,
): void {
  if (state.currentMaskLo === null || state.currentMaskHi === null) return;
  const idx = STUDIO_LAYER_INDEX.get(layerId);
  if (idx === undefined) return;
  if (idx < 32) {
    const bit = 1 << idx;
    state.currentMaskLo = (visible ? state.currentMaskLo | bit : state.currentMaskLo & ~bit) >>> 0;
  } else {
    const bit = 1 << (idx - 32);
    state.currentMaskHi = (visible ? state.currentMaskHi | bit : state.currentMaskHi & ~bit) >>> 0;
  }
}

export function applyCachedEngineState(
  state: RendererHostState,
  eng: StudioWebGl2GpuEngine,
  world?: WorldState,
): void {
  const radius = state.pendingPlanetRadiusMeters ?? world?.meta.planetRadiusMeters;
  if (radius !== undefined && Number.isFinite(radius) && radius > 1) {
    eng.set_planet_radius_meters(radius);
  }
  eng.set_style(state.currentStyleId);
  if (state.currentMaskLo !== null && state.currentMaskHi !== null) {
    eng.set_visibility_mask(state.currentMaskLo, state.currentMaskHi);
  }
  for (const [layerId, visible] of state.pendingLayerOverrides) {
    eng.set_layer_visibility(layerId, visible);
  }
  state.pendingLayerOverrides.clear();
  for (const [layerId, opacity] of state.pendingLayerOpacities) {
    eng.set_layer_opacity(layerId, opacity);
  }
  if (state.pendingHighlightRing !== null) {
    eng.set_highlight_ring(state.pendingHighlightRing);
  }
}

export function syncCameraAndViewport(
  state: RendererHostState,
  eng: StudioWebGl2GpuEngine,
  cam: CameraSnapshot,
): void {
  const vp = state.lastViewport;
  if (
    !vp ||
    vp.widthCssPx !== cam.widthCssPx ||
    vp.heightCssPx !== cam.heightCssPx ||
    vp.dpr !== cam.dpr
  ) {
    state.lastViewport = {
      widthCssPx: cam.widthCssPx,
      heightCssPx: cam.heightCssPx,
      dpr: cam.dpr,
    };
    eng.resize(cam.widthCssPx, cam.heightCssPx, cam.dpr);
  }
  eng.set_camera(cam.centerLon, cam.centerLat, cam.zoom);
}
