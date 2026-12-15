import type { TileCoord, WorldState } from '@fantasy-maps/core';
import type { LineGpuBuffers } from '../line-buffer.js';
import type { PolygonGpuBuffers } from '../polygon-buffer.js';

export type StaticPolygonLayerName = 'map-ocean' | 'landmass' | 'lakes' | 'biomes' | 'polities';
export type StaticLineLayerName = 'coastlines' | 'borders' | 'map-frame';

export const STATIC_LINE_LAYERS = new Set<string>(['coastlines', 'borders', 'map-frame']);

export interface StaticVectorTileBuffers {
  polygons: Record<StaticPolygonLayerName, PolygonGpuBuffers>;
  lines: Record<StaticLineLayerName, LineGpuBuffers>;
}

export interface TileBundleBuffers {
  terrainField: Float32Array;
  staticVectors: StaticVectorTileBuffers;
  riverWater: PolygonGpuBuffers;
  riverBars: PolygonGpuBuffers;
  riverLines: LineGpuBuffers;
}

export type StaticVectorTileAccelerator = (
  state: WorldState,
  coord: TileCoord,
) => StaticVectorTileBuffers | null;

export type TileBundleAccelerator = (
  state: WorldState,
  coord: TileCoord,
) => TileBundleBuffers | null;

let staticVectorTileAccelerator: StaticVectorTileAccelerator | null = null;
let tileBundleAccelerator: TileBundleAccelerator | null = null;

/** Registers an optional WASM accelerator compiling all 8 static polygon/line layers directly in Rust/Rayon. */
export function setStaticVectorTileAccelerator(fn: StaticVectorTileAccelerator | null): void {
  staticVectorTileAccelerator = fn;
}

export function getStaticVectorTileAccelerator(): StaticVectorTileAccelerator | null {
  return staticVectorTileAccelerator;
}

/**
 * Registers an optional fused WASM accelerator compiling terrain field + 8 static vector layers +
 * river water/bars + river lines in ONE WASM call with parallel Rayon cache build and tile clipping.
 */
export function setTileBundleAccelerator(fn: TileBundleAccelerator | null): void {
  tileBundleAccelerator = fn;
}

export function getTileBundleAccelerator(): TileBundleAccelerator | null {
  return tileBundleAccelerator;
}

export function hasStaticVectorTileAccelerator(): boolean {
  return staticVectorTileAccelerator !== null || tileBundleAccelerator !== null;
}
