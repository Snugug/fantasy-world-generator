import type { TileCoord, WorldState } from '@fantasy-maps/core';
import type { LineGpuBuffers } from '../line-buffer.js';
import type { PolygonGpuBuffers } from '../polygon-buffer.js';

export type StaticPolygonLayerName = 'map-ocean' | 'landmass' | 'lakes' | 'biomes' | 'polities';
export type StaticLineLayerName = 'coastlines' | 'borders' | 'map-frame';

export interface StaticVectorTileBuffers {
  polygons: Record<StaticPolygonLayerName, PolygonGpuBuffers>;
  lines: Record<StaticLineLayerName, LineGpuBuffers>;
}

/** The layers of one tile compiled in Rust/WASM (`compileTileBundleWasm`). */
export interface TileBundleBuffers {
  terrainField: Float32Array;
  staticVectors: StaticVectorTileBuffers;
  riverWater: PolygonGpuBuffers;
  riverBars: PolygonGpuBuffers;
  riverLines: LineGpuBuffers;
}

export type TileBundleAccelerator = (state: WorldState, coord: TileCoord) => TileBundleBuffers | null;

let tileBundleAccelerator: TileBundleAccelerator | null = null;

/**
 * Registers the Rust/WASM tile bundle compiler (`compileTileBundleWasm` from
 * `@fantasy-maps/worldgen`): terrain field, the 8 static vector layers, river water/bars and
 * river lines in one call. Every worker that compiles tiles must register it first.
 */
export function setTileBundleAccelerator(fn: TileBundleAccelerator | null): void {
  tileBundleAccelerator = fn;
}

/** Compiles the Rust/WASM layers of tile `coord`; throws when no compiler is registered. */
export function compileTileBundle(state: WorldState, coord: TileCoord): TileBundleBuffers {
  const bundle = tileBundleAccelerator?.(state, coord) ?? null;
  if (!bundle) {
    throw new Error(
      'TilePipeline.getTile: no tile bundle compiler; call setTileBundleAccelerator(compileTileBundleWasm) after initWorldgen()',
    );
  }
  return bundle;
}
