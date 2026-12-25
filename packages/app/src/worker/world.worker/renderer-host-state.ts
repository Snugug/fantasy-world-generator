import type { WorldState } from '@fantasy-maps/core';
import type { getWasm } from '@fantasy-maps/worldgen';
import { STUDIO_LAYER_INDEX } from '../../lib/renderer/layer-mask.js';
import type { SdfGlyphAtlas } from '../../lib/renderer/sdf-glyph-atlas.js';

type BaseWebGl2GpuEngine = ReturnType<
  ReturnType<typeof getWasm>['BakeoffWebGl2GpuEngine']['new_context']
>;

export interface StudioWebGl2GpuEngine extends BaseWebGl2GpuEngine {
  set_layer_visibility(layer_id: string, visible: boolean): void;
  set_visibility_mask(lo: number, hi: number): void;
  set_layer_opacity(layer_id: string, opacity: number): void;
  set_planet_radius_meters(radius_m: number): void;
  set_highlight_ring(lon_lat_flat: Float64Array | number[]): void;
  invalidate_region(min_lon: number, min_lat: number, max_lon: number, max_lat: number): void;
  invalidate_settlement(settlement_idx: number): void;
  resize(width_px: number, height_px: number, dpr: number): void;
  poll_gpu_fence(): boolean;
  visible_symbols_snapshot(): Float32Array;
}

export interface InFlightGpuFrame {
  frameSeq: number;
  pendingTiles: number;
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
  pendingWorld: { state: WorldState; glyphAtlas: SdfGlyphAtlas } | null;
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
  lastRenderMs: number;
  /**
   * Set while a newly attached world has not yet been drawn whole: `'stale-camera'` until the
   * page frames it, then `'page-camera'`, when every missing terrain tile is drawn in one frame
   * (the loading screen still covers the map, so there is no interaction to keep smooth).
   */
  firstPaint: 'stale-camera' | 'page-camera' | null;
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
    lastRenderMs: 0,
    firstPaint: null,
    attachNonce: 0,
    wasmReady: false,
  };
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
