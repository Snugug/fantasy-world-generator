// `StampedKdEntry`, `indexCache`, `computeCoordStamp`, `computeTerrainStamp`, `invalidateWorldTerrainCache`, `getCellKdIndex` and what goes with them.
import {
  buildVolcanoReliefField,
  computeGroundField,
  evaluateVolcanicReliefAtLonLat,
  type GroundField,
  siteStartTriangles,
  type VolcanoReliefField,
  type WorldState,
} from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';
import KDBush from 'kdbush';

export const TERRAIN_TILE_INNER = 256;

export const TERRAIN_TILE_SKIRT = 2;

export const TERRAIN_TILE_SIZE = TERRAIN_TILE_INNER + TERRAIN_TILE_SKIRT * 2; // 260x260 with 2px neighbor skirt

export interface StampedKdEntry {
  stamp: string;
  index: KDBush;
}

const indexCache = new WeakMap<WorldState, StampedKdEntry>();

function computeCoordStamp(state: WorldState): string {
  const { meta, mesh } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const mid = n >>> 1;
  return `${n}:${minLon}:${minLat}:${maxLon}:${maxLat}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[mid] ?? 0}:${mesh.cellLat[mid] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}`;
}

export function computeTerrainStamp(state: WorldState): string {
  const { cells, mesh, volcanoes } = state;
  const mid = mesh.cellCount >>> 1;
  const vCount = volcanoes?.length ?? 0;
  const v0 = vCount > 0 ? `${volcanoes[0]!.lon}:${volcanoes[0]!.lat}` : '';
  return `${computeCoordStamp(state)}:${cells.elevationMeters[0] ?? 0}:${cells.tempMeanC[0] ?? 0}:${cells.precipMm[0] ?? 0}:${cells.tempMeanC[mid] ?? 0}:${cells.precipMm[mid] ?? 0}:v${vCount}:${v0}`;
}

export function invalidateWorldTerrainCache(state: WorldState): void {
  indexCache.delete(state);
  terrainCache.delete(state);
}

export function getCellKdIndex(state: WorldState): KDBush {
  const stamp = computeCoordStamp(state);
  const existing = indexCache.get(state);
  if (existing && existing.stamp === stamp) {
    return existing.index;
  }
  const idx = new KDBush(state.mesh.cellCount);
  for (let c = 0; c < state.mesh.cellCount; c++) {
    idx.add(state.mesh.cellLon[c]!, state.mesh.cellLat[c]!);
  }
  idx.finish();
  indexCache.set(state, { stamp, index: idx });
  return idx;
}

export interface TerrainCacheSnapshot {
  stamp: string;
  realCellCount: number;
  totalSiteCount: number;
  pts: Float64Array;
  elev: Float32Array;
  baseElev: Float32Array;
  precip: Float32Array;
  temp: Float32Array;
  gradLon: Float32Array;
  gradLat: Float32Array;
  reach: Float32Array;
  avgSpacing: number;
  decayScale: number;
  minHalfDistSq: Float64Array;
}

export interface CachedDelaunayTerrain {
  realCellCount: number;
  totalSiteCount: number;
  pts: Float64Array;
  elev: Float32Array;
  /** Smooth pre-volcano cell elevations for Renka-Shepard interpolation (equals `cells.elevationMeters` when no volcanoes exist). */
  baseElev: Float32Array;
  /** Precomputed analytical volcanic relief field added on top of `baseElev` interpolation. */
  volcanoRelief: VolcanoReliefField;
  precip: Float32Array;
  temp: Float32Array;
  gradLon: Float32Array;
  gradLat: Float32Array;
  delaunay: Delaunay<Float64Array>;
  siteStartTri: Int32Array;
  /** The smooth ground's per-cell data (core terrain-surface). */
  ground: GroundField;
  avgSpacing: number;
  decayScale: number;
  /** Squared half-distance to the nearest Delaunay neighbor for each real cell (guaranteed Voronoi interior). */
  minHalfDistSq: Float64Array;
  lastCell: number;
  lastTri: number;
}

export interface StampedTerrainEntry {
  stamp: string;
  terrain: CachedDelaunayTerrain;
}

export const terrainCache = new WeakMap<WorldState, StampedTerrainEntry>();

function computeMinHalfDistSq(delaunay: Delaunay<Float64Array>, pts: Float64Array, realCellCount: number): Float64Array {
  const minD2 = new Float64Array(realCellCount);
  minD2.fill(Infinity);
  const triangles = delaunay.triangles;
  for (let e = 0; e < triangles.length; e += 3) {
    const a = triangles[e]!;
    const b = triangles[e + 1]!;
    const c = triangles[e + 2]!;
    const ax = pts[a * 2]!;
    const ay = pts[a * 2 + 1]!;
    const bx = pts[b * 2]!;
    const by = pts[b * 2 + 1]!;
    const cx = pts[c * 2]!;
    const cy = pts[c * 2 + 1]!;

    const dab = (ax - bx) * (ax - bx) + (ay - by) * (ay - by);
    if (a < realCellCount && dab < minD2[a]!) minD2[a] = dab;
    if (b < realCellCount && dab < minD2[b]!) minD2[b] = dab;

    const dbc = (bx - cx) * (bx - cx) + (by - cy) * (by - cy);
    if (b < realCellCount && dbc < minD2[b]!) minD2[b] = dbc;
    if (c < realCellCount && dbc < minD2[c]!) minD2[c] = dbc;

    const dca = (cx - ax) * (cx - ax) + (cy - ay) * (cy - ay);
    if (c < realCellCount && dca < minD2[c]!) minD2[c] = dca;
    if (a < realCellCount && dca < minD2[a]!) minD2[a] = dca;
  }
  for (let i = 0; i < realCellCount; i++) {
    const v = minD2[i]!;
    // Slightly below 0.25 (= 0.5^2) to guard against floating-point edge ties
    minD2[i] = Number.isFinite(v) ? v * 0.249999 : 0;
  }
  return minD2;
}

function sampleGhostShepard(
  state: WorldState,
  kd: KDBush,
  gx: number,
  gy: number,
  distFromBounds: number,
  avgSpacing: number,
  span: number,
): [number, number, number] {
  const { mesh, cells } = state;
  const searchR = Math.max(avgSpacing * 3.0, distFromBounds + avgSpacing * 2.5);
  let ids = kd.within(gx, gy, searchR);
  if (ids.length === 0) {
    ids = kd.within(gx, gy, span * 2.5 + distFromBounds);
  }

  const soft = 0.5 * avgSpacing * avgSpacing;
  let wSum = 0;
  let eSum = 0;
  let pSum = 0;
  let tSum = 0;

  if (ids.length > 0) {
    for (let i = 0; i < ids.length; i++) {
      const cid = ids[i]!;
      const dx = mesh.cellLon[cid]! - gx;
      const dy = mesh.cellLat[cid]! - gy;
      const denom = dx * dx + dy * dy + soft;
      const w = 1 / (denom * denom);
      wSum += w;
      eSum += cells.elevationMeters[cid]! * w;
      pSum += cells.precipMm[cid]! * w;
      tSum += cells.tempMeanC[cid]! * w;
    }
  } else {
    for (let cid = 0; cid < mesh.cellCount; cid++) {
      const dx = mesh.cellLon[cid]! - gx;
      const dy = mesh.cellLat[cid]! - gy;
      const denom = dx * dx + dy * dy + soft;
      const w = 1 / (denom * denom);
      wSum += w;
      eSum += cells.elevationMeters[cid]! * w;
      pSum += cells.precipMm[cid]! * w;
      tSum += cells.tempMeanC[cid]! * w;
    }
  }

  if (wSum <= 0) return [-2200, 400, 12];
  return [eSum / wSum, pSum / wSum, tSum / wSum];
}

export function getCachedDelaunayTerrain(state: WorldState, kd: KDBush): CachedDelaunayTerrain {
  const stamp = computeTerrainStamp(state);
  const existing = terrainCache.get(state);
  if (existing && existing.stamp === stamp) return existing.terrain;

  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-3, maxLon - minLon);
  const spanLat = Math.max(1e-3, maxLat - minLat);
  const span = Math.max(spanLon, spanLat);
  const avgSpacing = Math.max(1e-3, Math.sqrt((spanLon * spanLat) / Math.max(1, n)));
  const decayScale = Math.max(0.5, span * 0.25);

  // Build ghost perimeter rings outside meta.bounds so all interior and near-boundary queries
  // fall strictly inside well-shaped Delaunay triangles with zero convex-hull slivers.
  const ghostCoords: Array<[number, number, number]> = [];
  const pushPerimeterRing = (offset: number, step: number): void => {
    const x0 = minLon - offset;
    const x1 = maxLon + offset;
    const y0 = minLat - offset;
    const y1 = maxLat + offset;
    const nx = Math.max(4, Math.ceil((x1 - x0) / step));
    const ny = Math.max(4, Math.ceil((y1 - y0) / step));

    for (let i = 0; i <= nx; i++) {
      const x = x0 + ((x1 - x0) * i) / nx;
      ghostCoords.push([x, y0, offset]);
      ghostCoords.push([x, y1, offset]);
    }
    for (let j = 1; j < ny; j++) {
      const y = y0 + ((y1 - y0) * j) / ny;
      ghostCoords.push([x0, y, offset]);
      ghostCoords.push([x1, y, offset]);
    }
  };

  pushPerimeterRing(avgSpacing * 1.15, avgSpacing * 1.25);
  pushPerimeterRing(avgSpacing * 3.0, avgSpacing * 2.5);
  pushPerimeterRing(decayScale * 4.8, Math.max(avgSpacing * 4.0, (span + decayScale * 9.6) / 6));

  const totalSiteCount = n + ghostCoords.length;
  const pts = new Float64Array(totalSiteCount * 2);
  const elev = new Float32Array(totalSiteCount);
  const precip = new Float32Array(totalSiteCount);
  const temp = new Float32Array(totalSiteCount);
  const gradLon = new Float32Array(totalSiteCount);
  const gradLat = new Float32Array(totalSiteCount);

  const volcanoRelief = buildVolcanoReliefField(state);
  let baseElev: Float32Array;
  if (volcanoRelief.specs.length > 0) {
    baseElev = new Float32Array(cells.elevationMeters);
    for (let c = 0; c < n; c++) {
      const delta = evaluateVolcanicReliefAtLonLat(volcanoRelief, mesh.cellLon[c]!, mesh.cellLat[c]!);
      if (delta > 0) {
        baseElev[c] = cells.elevationMeters[c]! - delta;
      }
    }
  } else {
    baseElev = cells.elevationMeters;
  }

  for (let c = 0; c < n; c++) {
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    pts[c * 2] = lon;
    pts[c * 2 + 1] = lat;
    elev[c] = cells.elevationMeters[c]!;
    precip[c] = cells.precipMm[c]!;
    temp[c] = cells.tempMeanC[c]!;
  }
  // Each cell's limited slope & reach: computed on the smooth pre-volcano base so sub-cell
  // craters and calderas add back cleanly without Voronoi ringing or cell-center drift.
  const ground = computeGroundField(state, baseElev);
  gradLon.set(ground.gradLon);
  gradLat.set(ground.gradLat);

  for (let g = 0; g < ghostCoords.length; g++) {
    const idx = n + g;
    const [gx, gy, offset] = ghostCoords[g]!;
    pts[idx * 2] = gx;
    pts[idx * 2 + 1] = gy;
    const [ge, gp, gt] = sampleGhostShepard(state, kd, gx, gy, offset, avgSpacing, span);
    elev[idx] = ge;
    precip[idx] = gp;
    temp[idx] = gt;
  }

  const delaunay = new Delaunay(pts);
  const siteStartTri = siteStartTriangles(delaunay, totalSiteCount);
  const minHalfDistSq = computeMinHalfDistSq(delaunay, pts, n);

  const cached: CachedDelaunayTerrain = {
    realCellCount: n,
    totalSiteCount,
    pts,
    elev,
    baseElev,
    volcanoRelief,
    precip,
    temp,
    gradLon,
    gradLat,
    delaunay,
    siteStartTri,
    ground,
    avgSpacing,
    decayScale,
    minHalfDistSq,
    lastCell: 0,
    lastTri: 0,
  };
  terrainCache.set(state, { stamp, terrain: cached });
  return cached;
}
