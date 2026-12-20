import { clampLat, lonLatToMercatorNormalized } from '@fantasy-maps/core';
import type { BakeoffStyleId } from '../types.js';
import { isPassVisibleAtZoom, type LayerPassSpec } from './theme-plan.js';

export const TILE_PX = 512;
export const TILE_EXTENT = 4096;

export interface TileKey {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface CameraViewState {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthCssPx: number;
  heightCssPx: number;
  dpr: number;
  planetRadiusMeters: number;
}

export interface RenderSlot {
  readonly view: TileKey;
  readonly data: TileKey;
  readonly scissor: readonly [number, number, number, number];
  readonly matrix: Float32Array;
}

export function tileKeyStr(coord: TileKey): string {
  return `${coord.z}/${coord.x}/${coord.y}`;
}

export function worldPixels(zoom: number): number {
  return TILE_PX * Math.pow(2, zoom);
}

export function framebufferSize(cam: CameraViewState): { width: number; height: number } {
  const dpr = Math.max(1, cam.dpr);
  return {
    width: Math.max(1, Math.round(Math.max(1, cam.widthCssPx) * dpr)),
    height: Math.max(1, Math.round(Math.max(1, cam.heightCssPx) * dpr)),
  };
}

export function computePxPerMeter(cam: CameraViewState): number {
  const cosLat = Math.max(0.15, Math.cos((clampLat(cam.centerLat) * Math.PI) / 180));
  const radius = Math.max(1, cam.planetRadiusMeters);
  return worldPixels(cam.zoom) / (2 * Math.PI * radius * cosLat);
}

/** Returns all slippy tiles at `min(maxZoom, floor(zoom))` overlapping the viewport. */
export function visibleTiles(cam: CameraViewState, maxZoom = 20): TileKey[] {
  const z = Math.min(maxZoom, Math.max(0, Math.floor(cam.zoom)));
  const scale = Math.pow(2, z);
  const wp = worldPixels(cam.zoom);
  const [cx, cy] = lonLatToMercatorNormalized(cam.centerLon, cam.centerLat);
  const halfW = (Math.max(1, cam.widthCssPx) * 0.5) / wp;
  const halfH = (Math.max(1, cam.heightCssPx) * 0.5) / wp;
  const maxIdx = Math.max(0, scale - 1);

  const minX = Math.max(0, Math.min(maxIdx, Math.floor((cx - halfW) * scale)));
  const maxX = Math.max(0, Math.min(maxIdx, Math.floor((cx + halfW) * scale)));
  const minY = Math.max(0, Math.min(maxIdx, Math.floor((cy - halfH) * scale)));
  const maxY = Math.max(0, Math.min(maxIdx, Math.floor((cy + halfH) * scale)));

  const out: TileKey[] = [];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      out.push({ z, x, y });
    }
  }
  return out;
}

/** Column-major 4x4 matrix mapping tile `[0..4096]` to native WebGPU NDC (`y=+1` top, `z=0`). */
export function computeTileMatrixWebGpu(cam: CameraViewState, coord: TileKey): Float32Array {
  const wp = worldPixels(cam.zoom);
  const tileScale = Math.pow(2, coord.z);
  const tileScreenPx = wp / tileScale;
  const width = Math.max(1, cam.widthCssPx);
  const height = Math.max(1, cam.heightCssPx);
  const [cx, cy] = lonLatToMercatorNormalized(cam.centerLon, cam.centerLat);
  const originX = (coord.x / tileScale - cx) * wp + width * 0.5;
  const originY = (coord.y / tileScale - cy) * wp + height * 0.5;

  const sx = (tileScreenPx / TILE_EXTENT) * (2 / width);
  const sy = -(tileScreenPx / TILE_EXTENT) * (2 / height);
  const tx = (originX / width) * 2 - 1;
  const ty = 1 - (originY / height) * 2;
  return new Float32Array([
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, 1, 0,
    tx, ty, 0, 1,
  ]);
}

/** Top-down WebGPU scissor `[x, y, width, height]` (`y = 0` at framebuffer top). */
export function computeScissorWebGpu(
  cam: CameraViewState,
  coord: TileKey,
): readonly [number, number, number, number] {
  const { width: fbW, height: fbH } = framebufferSize(cam);
  const wp = worldPixels(cam.zoom);
  const tileScale = Math.pow(2, coord.z);
  const width = Math.max(1, cam.widthCssPx);
  const height = Math.max(1, cam.heightCssPx);
  const [cx, cy] = lonLatToMercatorNormalized(cam.centerLon, cam.centerLat);

  const edgeX = (gx: number): number => {
    const sx = (gx / tileScale - cx) * wp + width * 0.5;
    return Math.max(0, Math.min(fbW, Math.round((sx / width) * fbW)));
  };
  const edgeY = (gy: number): number => {
    const sy = (gy / tileScale - cy) * wp + height * 0.5;
    return Math.max(0, Math.min(fbH, Math.round((sy / height) * fbH)));
  };

  const x0 = edgeX(coord.x);
  const x1 = edgeX(coord.x + 1);
  const yTop = edgeY(coord.y);
  const yBot = edgeY(coord.y + 1);
  return [x0, yTop, Math.max(0, x1 - x0), Math.max(0, yBot - yTop)];
}

function parentKey(coord: TileKey): TileKey | null {
  if (coord.z <= 0) return null;
  return { z: coord.z - 1, x: coord.x >> 1, y: coord.y >> 1 };
}

function childKeys(coord: TileKey): TileKey[] {
  const cz = coord.z + 1;
  const cx = coord.x << 1;
  const cy = coord.y << 1;
  return [
    { z: cz, x: cx, y: cy },
    { z: cz, x: cx + 1, y: cy },
    { z: cz, x: cx, y: cy + 1 },
    { z: cz, x: cx + 1, y: cy + 1 },
  ];
}

function findCachedAncestor(
  coord: TileKey,
  hasTile: (key: string) => boolean,
  maxAncestor: number,
): TileKey | null {
  let cur: TileKey | null = coord;
  for (let i = 0; i < maxAncestor; i++) {
    cur = parentKey(cur);
    if (!cur) return null;
    if (hasTile(tileKeyStr(cur))) return cur;
  }
  return null;
}

function pushSlot(cam: CameraViewState, view: TileKey, data: TileKey, out: RenderSlot[]): void {
  const scissor = computeScissorWebGpu(cam, view);
  if (scissor[2] <= 0 || scissor[3] <= 0) return;
  out.push({ view, data, scissor, matrix: computeTileMatrixWebGpu(cam, data) });
}

/** Resolves non-overlapping render slots (with child/ancestor fallback) and missing tiles. */
export function resolveRenderSlots(
  cam: CameraViewState,
  hasTile: (key: string) => boolean,
  maxAncestor = 4,
): { slots: RenderSlot[]; missing: TileKey[] } {
  const visible = visibleTiles(cam, 20);
  const slots: RenderSlot[] = [];
  const missing: TileKey[] = [];

  for (const view of visible) {
    if (hasTile(tileKeyStr(view))) {
      pushSlot(cam, view, view, slots);
      continue;
    }
    missing.push(view);
    const anc = findCachedAncestor(view, hasTile, maxAncestor);
    const children = view.z < 20 ? childKeys(view) : [];
    const hasChild = children.some((c) => hasTile(tileKeyStr(c)));
    if (hasChild) {
      for (const child of children) {
        if (hasTile(tileKeyStr(child))) pushSlot(cam, child, child, slots);
        else if (anc) pushSlot(cam, child, anc, slots);
      }
    } else if (anc) {
      pushSlot(cam, view, anc, slots);
    }
  }
  return { slots, missing };
}

/**
 * Computes a deterministic cache key for `GPURenderBundle` reuse across pan/zoom frames.
 * Changes ONLY when the style, active zoom pass-visibility bitmask, visible tile data set,
 * or any referenced tile's GPU resource revision changes.
 */
export function computeBundleCacheKey(
  styleId: BakeoffStyleId,
  zoom: number,
  plan: ReadonlyArray<LayerPassSpec>,
  slots: ReadonlyArray<RenderSlot>,
  revisionOf: (dataKey: string) => number,
): string {
  let passMaskLo = 0;
  let passMaskHi = 0;
  for (let i = 0; i < plan.length; i++) {
    if (!isPassVisibleAtZoom(plan[i]!, zoom)) continue;
    if (i < 31) passMaskLo |= 1 << i;
    else passMaskHi |= 1 << (i - 31);
  }
  const slotPart = slots
    .map((s) => {
      const dk = tileKeyStr(s.data);
      return `${tileKeyStr(s.view)}@${dk}#${revisionOf(dk)}`;
    })
    .join(',');
  return `${styleId}|${passMaskLo}:${passMaskHi}|${slotPart}`;
}
