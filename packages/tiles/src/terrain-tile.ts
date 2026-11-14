import KDBush from 'kdbush';
import { mercatorNormalizedToLonLat, type TileCoord, type WorldState } from '@fantasy-maps/core';

export const TERRAIN_TILE_INNER = 128;
export const TERRAIN_TILE_SIZE = TERRAIN_TILE_INNER + 2; // 130x130 with 1px neighbor skirt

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

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export function sampleWorldTerrainAt(
  state: WorldState,
  kd: KDBush,
  lon: number,
  lat: number,
): [number, number, number, number] {
  const { meta, mesh, cells } = state;
  const span = Math.max(
    1e-3,
    meta.bounds.maxLon - meta.bounds.minLon,
    meta.bounds.maxLat - meta.bounds.minLat,
  );
  const r = Math.max(0.18, (span / Math.sqrt(Math.max(1, mesh.cellCount))) * 1.65);
  const r2 = r * r;

  const dxOut = Math.max(0, meta.bounds.minLon - lon, lon - meta.bounds.maxLon);
  const dyOut = Math.max(0, meta.bounds.minLat - lat, lat - meta.bounds.maxLat);
  const distOut = Math.hypot(dxOut, dyOut);

  const neighbors = kd.within(lon, lat, r);

  let wSumAll = 0;
  let elevAll = 0;
  let precipAll = 0;
  let tempAll = 0;
  let wSumLand = 0;
  let elevLand = 0;
  let nearestD2 = Infinity;
  let nearestCid = -1;

  for (let i = 0; i < neighbors.length; i++) {
    const cid = neighbors[i]!;
    const dx = mesh.cellLon[cid]! - lon;
    const dy = mesh.cellLat[cid]! - lat;
    const d2 = dx * dx + dy * dy;
    const h = cells.elevationMeters[cid]!;

    if (d2 < 1e-10) {
      return [h, cells.precipMm[cid]!, cells.tempMeanC[cid]!, h >= 0 ? 1 : 0];
    }
    if (d2 < nearestD2) {
      nearestD2 = d2;
      nearestCid = cid;
    }

    const u = d2 / r2;
    const falloff = 1 - u;
    if (falloff <= 0) continue;
    // Dimensionless scale-invariant compact IDW weight
    const w = (falloff * falloff) / (u * u);
    wSumAll += w;
    elevAll += h * w;
    precipAll += cells.precipMm[cid]! * w;
    tempAll += cells.tempMeanC[cid]! * w;

    if (h >= 0) {
      wSumLand += w;
      elevLand += h * w;
    }
  }

  let compactElev = -2200;
  let compactPrecip = 400;
  let compactTemp = 12;

  if (wSumAll > 0) {
    const allAvg = elevAll / wSumAll;
    compactPrecip = precipAll / wSumAll;
    compactTemp = tempAll / wSumAll;
    if (wSumLand > 0) {
      // Keep coastal land elevation non-negative right up to and past smoothed vector coastlines,
      // while blending smoothly into ocean bathymetry far offshore near the kernel edge.
      const landAvg = elevLand / wSumLand;
      const landShare = wSumLand / wSumAll;
      const landBlend = landShare >= 0.06 ? 1 : smoothstep01(landShare / 0.06);
      compactElev = allAvg + (landAvg - allAvg) * landBlend;
    } else {
      compactElev = allAvg;
    }
  }

  let finalElev = compactElev;
  let finalPrecip = compactPrecip;
  let finalTemp = compactTemp;

  // Smooth C1 fallback when moving into sparse/open-ocean regions beyond compact radius r
  if (wSumAll < 0.35) {
    const wideR = Math.max(r * 4.5, distOut + r * 3.0);
    const wideIds = kd.within(lon, lat, wideR);
    let wWideSum = 0;
    let wideElev = 0;
    let widePrecip = 0;
    let wideTemp = 0;
    const soft = 0.35 * r2;

    if (wideIds.length > 0) {
      for (let i = 0; i < wideIds.length; i++) {
        const cid = wideIds[i]!;
        const dx = mesh.cellLon[cid]! - lon;
        const dy = mesh.cellLat[cid]! - lat;
        const d2 = dx * dx + dy * dy;
        if (d2 < nearestD2) {
          nearestD2 = d2;
          nearestCid = cid;
        }
        const denom = d2 + soft;
        const w = (r2 * r2) / (denom * denom);
        wWideSum += w;
        wideElev += cells.elevationMeters[cid]! * w;
        widePrecip += cells.precipMm[cid]! * w;
        wideTemp += cells.tempMeanC[cid]! * w;
      }
    } else {
      for (let cid = 0; cid < mesh.cellCount; cid++) {
        const dx = mesh.cellLon[cid]! - lon;
        const dy = mesh.cellLat[cid]! - lat;
        const d2 = dx * dx + dy * dy;
        if (d2 < nearestD2) {
          nearestD2 = d2;
          nearestCid = cid;
        }
        const denom = d2 + soft;
        const w = (r2 * r2) / (denom * denom);
        wWideSum += w;
        wideElev += cells.elevationMeters[cid]! * w;
        widePrecip += cells.precipMm[cid]! * w;
        wideTemp += cells.tempMeanC[cid]! * w;
      }
    }

    const fallbackElev = wWideSum > 0 ? wideElev / wWideSum : -2200;
    const fallbackPrecip = wWideSum > 0 ? widePrecip / wWideSum : 400;
    const fallbackTemp = wWideSum > 0 ? wideTemp / wWideSum : 12;

    const k = smoothstep01(wSumAll / 0.35);
    finalElev = fallbackElev + (compactElev - fallbackElev) * k;
    finalPrecip = fallbackPrecip + (compactPrecip - fallbackPrecip) * k;
    finalTemp = fallbackTemp + (compactTemp - fallbackTemp) * k;
  }

  // Smooth C1 abyssal decay outside world bounds (zero value & zero derivative at distOut == 0)
  if (distOut > 0) {
    const decayScale = Math.max(0.5, span * 0.25);
    const ratio = distOut / decayScale;
    const abyssMix = 1 - Math.exp(-ratio * ratio);
    finalElev = finalElev + (-2400 - finalElev) * abyssMix;
    finalPrecip = finalPrecip + (400 - finalPrecip) * abyssMix;
    finalTemp = finalTemp + (12 - finalTemp) * abyssMix;
  }

  const nearestIsLand =
    distOut <= r && nearestCid >= 0 && cells.elevationMeters[nearestCid]! >= 0 ? 1 : 0;

  return [finalElev, finalPrecip, finalTemp, nearestIsLand];
}

export function buildTerrainFieldTile(state: WorldState, coord: TileCoord): Float32Array {
  const kd = getCellKdIndex(state);
  const out = new Float32Array(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);
  const scale = 2 ** coord.z;

  // Row/col 1..128 cover [0..1] inside tile at texel centers ((i - 0.5) / 128).
  // Row/col 0 samples (-0.5 / 128) == neighbor tile's col 128 ((127.5 / 128) - 1), guaranteeing exact skirt equality!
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
