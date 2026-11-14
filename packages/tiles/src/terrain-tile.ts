import KDBush from 'kdbush';
import { mercatorNormalizedToLonLat, type TileCoord, type WorldState } from '@fantasy-maps/core';

export const TERRAIN_TILE_INNER = 64;
export const TERRAIN_TILE_SIZE = TERRAIN_TILE_INNER + 2; // 66x66 with 1px neighbor skirt

const indexCache = new WeakMap<WorldState, KDBush>();

export function getCellKdIndex(state: WorldState): KDBush {
  let idx = indexCache.get(state);
  if (!idx) {
    idx = new KDBush(state.mesh.cellCount);
    for (let c = 0; c < state.mesh.cellCount; c++) {
      idx.add(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!);
    }
    idx.finish();
    indexCache.set(state, idx);
  }
  return idx;
}

export function sampleWorldTerrainAt(
  state: WorldState,
  kd: KDBush,
  lon: number,
  lat: number,
): [number, number, number, number] {
  const { meta, mesh, cells } = state;
  if (
    lon < meta.bounds.minLon ||
    lon > meta.bounds.maxLon ||
    lat < meta.bounds.minLat ||
    lat > meta.bounds.maxLat
  ) {
    return [-1800, 400, 12, 0];
  }

  // Smooth compact radial-falloff IDW across Voronoi cell centers within radius r
  const span = Math.max(meta.bounds.maxLon - meta.bounds.minLon, meta.bounds.maxLat - meta.bounds.minLat);
  const r = Math.max(0.4, (span / Math.sqrt(mesh.cellCount)) * 2.6);
  const r2 = r * r;
  const neighbors = kd.within(lon, lat, r);

  let wSum = 0;
  let elev = 0;
  let precip = 0;
  let temp = 0;
  for (let i = 0; i < neighbors.length; i++) {
    const cid = neighbors[i]!;
    const dx = mesh.cellLon[cid]! - lon;
    const dy = mesh.cellLat[cid]! - lat;
    const d2 = dx * dx + dy * dy;
    if (d2 < 1e-10) {
      const h = cells.elevationMeters[cid]!;
      return [h, cells.precipMm[cid]!, cells.tempMeanC[cid]!, h >= 0 ? 1 : 0];
    }
    const falloff = 1 - d2 / r2;
    if (falloff <= 0) continue;
    const w = (falloff * falloff) / (d2 * d2);
    wSum += w;
    elev += cells.elevationMeters[cid]! * w;
    precip += cells.precipMm[cid]! * w;
    temp += cells.tempMeanC[cid]! * w;
  }

  if (wSum === 0) {
    // Fallback nearest scan
    let bestC = 0;
    let bestD = Infinity;
    for (let c = 0; c < mesh.cellCount; c++) {
      const d = (mesh.cellLon[c]! - lon) ** 2 + (mesh.cellLat[c]! - lat) ** 2;
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    const nearestElev = cells.elevationMeters[bestC]!;
    return [nearestElev, cells.precipMm[bestC]!, cells.tempMeanC[bestC]!, nearestElev >= 0 ? 1 : 0];
  }

  const finalElev = elev / wSum;
  return [finalElev, precip / wSum, temp / wSum, finalElev >= 0 ? 1 : 0];
}

export function buildTerrainFieldTile(state: WorldState, coord: TileCoord): Float32Array {
  const kd = getCellKdIndex(state);
  const out = new Float32Array(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const scale = 2 ** coord.z;

  // Row/col 1..64 cover [0..1] inside tile at texel centers ((i - 0.5) / 64).
  // Row/col 0 samples (-0.5 / 64) == neighbor tile's col 64 ((63.5 / 64) - 1), guaranteeing exact skirt equality!
  for (let row = 0; row < TERRAIN_TILE_SIZE; row++) {
    const localV = (row - 0.5) / TERRAIN_TILE_INNER;
    const ny = Math.min(1 - 1e-9, Math.max(1e-9, (coord.y + localV) / scale));

    for (let col = 0; col < TERRAIN_TILE_SIZE; col++) {
      const localU = (col - 0.5) / TERRAIN_TILE_INNER;
      const nx = (coord.x + localU) / scale;
      const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
      const [elev, precip, temp, landMask] = sampleWorldTerrainAt(state, kd, lon, lat);

      const base = (row * TERRAIN_TILE_SIZE + col) * 4;
      out[base] = elev;
      out[base + 1] = precip;
      out[base + 2] = temp;
      out[base + 3] = landMask;
    }
  }

  return out;
}
