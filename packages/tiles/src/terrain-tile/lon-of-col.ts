import type { BuildTerrainFieldTileArgs } from './build-terrain-field-tile-args.js';
import {
  getCachedDelaunayTerrain,
  getCellKdIndex,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
  TERRAIN_TILE_SKIRT,
} from './get-cached-delaunay-terrain.js';
import { mercatorNormalizedToLonLat } from '@fantasy-maps/core';

/** Part of `buildTerrainFieldTile`: `kd`, `terrain`, `out`, `scale`, `lonOfCol`, `latOfRow` and what goes with them. */
export function terrainFieldTileLonOfCol(args: BuildTerrainFieldTileArgs) {
  const { coord, state } = args;
  const kd = getCellKdIndex(state);
  const terrain = getCachedDelaunayTerrain(state, kd);
  const out = new Float32Array(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const scale = 2 ** coord.z;
  const skirtCenterOffset = TERRAIN_TILE_SKIRT - 0.5;
  // A sample's longitude depends on its column alone, its latitude on its row alone.
  // With 2-texel skirt (260x260), col 2..257 cover [0..1] at texel centers (col - 1.5) / 256.
  const lonOfCol = new Float64Array(TERRAIN_TILE_SIZE);
  for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
    lonOfCol[col] = mercatorNormalizedToLonLat((coord.x + (col - skirtCenterOffset) / TERRAIN_TILE_INNER) / scale, 0.5)[0];
  }
  const latOfRow = new Float64Array(TERRAIN_TILE_SIZE);
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const localV = (row - skirtCenterOffset) / TERRAIN_TILE_INNER;
    const ny = Math.min(1 - 1e-9, Math.max(1e-9, (coord.y + localV) / scale));
    latOfRow[row] = mercatorNormalizedToLonLat(0.5, ny)[1];
  }
  const { minLon, minLat, maxLon, maxLat } = state.meta.bounds;
  const tileMinLon = lonOfCol[0]!;
  const tileMaxLon = lonOfCol[TERRAIN_TILE_SIZE - 1]!;
  const tileMaxLat = latOfRow[0]!;
  const tileMinLat = latOfRow[TERRAIN_TILE_SIZE - 1]!;
  const decayScale = terrain.decayScale;
  const decayCutoff = decayScale * 4.5;
  // Fast path 1: entire tile is strictly past the abyssal decay cutoff (constant deep ocean)
  const tileDxOut = Math.max(0, minLon - tileMaxLon, tileMinLon - maxLon);
  const tileDyOut = Math.max(0, minLat - tileMaxLat, tileMinLat - maxLat);
  return {
    decayCutoff, decayScale, kd, latOfRow, lonOfCol, maxLat, maxLon, minLat, minLon, out, terrain, tileDxOut, tileDyOut, tileMaxLat,
    tileMaxLon, tileMinLat, tileMinLon,
  };
}

export type TerrainFieldTileLonOfCol = ReturnType<typeof terrainFieldTileLonOfCol>;
