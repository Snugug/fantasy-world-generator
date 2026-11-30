// `segmentStaysOcean`, `isPointInDrawnOcean`, `ResolvedHarbor`, `findSafeOceanCrossing`, `pickSafeHarborPoint`.
import { getRouteSpatialCache, isOceanCell } from '../road-graph.js';
import type { Point2D } from '../spline.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import { oceanClearanceOf, segmentCrossesDrawnCoast } from './find-nearest-drawn-coast-point.js';
import { areMeshNeighborsOrEqual, landClearanceAt } from './land-clearance-at.js';
import { isInsideDrawnLandmass, landmassIndexOf } from './landmass-index-of.js';
import type { WorldState } from '@fantasy-maps/core';

export function segmentStaysOcean(
  state: WorldState,
  p0: Point2D,
  p1: Point2D,
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  const spatial = getRouteSpatialCache(state);
  if (spatial.deepOcean[hintCell] === 1) {
    const cStart = findNearestCell(state.mesh, x0, y0, hintCell);
    if (spatial.deepOcean[cStart] === 1) {
      const cEnd = findNearestCell(state.mesh, x1, y1, cStart);
      if (spatial.deepOcean[cEnd] === 1 && areMeshNeighborsOrEqual(state.mesh, cStart, cEnd)) {
        return true;
      }
    }
  }
  const eps = 3.5e-5; // ~3.5m shoreline clearance so Float32/Float64 interpolation never grazes coastal cells
  const landIdx = landmassIndexOf(state);
  if (!landIdx.empty) {
    if (
      isInsideDrawnLandmass(landIdx, x0, y0) ||
      isInsideDrawnLandmass(landIdx, x1, y1) ||
      segmentCrossesDrawnCoast(landIdx, x0, y0, x1, y1)
    ) {
      return false;
    }
    const mx = Math.fround((x0 + x1) * 0.5);
    const my = Math.fround((y0 + y1) * 0.5);
    if (
      isInsideDrawnLandmass(landIdx, x0 + eps, y0) ||
      isInsideDrawnLandmass(landIdx, x0 - eps, y0) ||
      isInsideDrawnLandmass(landIdx, x0, y0 + eps) ||
      isInsideDrawnLandmass(landIdx, x0, y0 - eps) ||
      isInsideDrawnLandmass(landIdx, x1 + eps, y1) ||
      isInsideDrawnLandmass(landIdx, x1 - eps, y1) ||
      isInsideDrawnLandmass(landIdx, x1, y1 + eps) ||
      isInsideDrawnLandmass(landIdx, x1, y1 - eps) ||
      isInsideDrawnLandmass(landIdx, mx, my)
    ) {
      return false;
    }
  }
  const span = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(48, Math.min(512, Math.ceil(span / 0.00075)));
  const clearance = oceanClearanceOf(state);
  const { mesh } = state;
  const stepDeg = span / steps;
  let hint = hintCell;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const lon64 = x0 + (x1 - x0) * t;
    const lat64 = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon64, lat64, hint);
    if (!isOceanCell(state, hint)) return false;
    {
      // Open sea: every centre within `clear` of this sample is ocean, and the sample's own cell
      // centre is `d` away. A point within `reach` of the sample is nearer to that centre than
      // `d + reach`, so its nearest centre is within `d + 2·reach` of the sample: ocean, while that
      // is under `clear`. The checks round this sample, and the samples that close, need no lookup.
      const bx = Math.max(0, Math.min(clearance.size - 1, Math.floor((lon64 - clearance.minLon) * clearance.invStepLon)));
      const by = Math.max(0, Math.min(clearance.size - 1, Math.floor((lat64 - clearance.minLat) * clearance.invStepLat)));
      const d = Math.hypot(mesh.cellLon[hint]! - lon64, mesh.cellLat[hint]! - lat64);
      // 2e-4 covers the shoreline clearance (eps), Float32 rounding of the sample, and rounding here.
      let reach = (clearance.clearDeg[by * clearance.size + bx]! - d) / 2 - 2e-4;
      // Nearer the coast, the same with the distance to the nearest centre that is not ocean itself.
      if (!(reach > 0)) reach = (landClearanceAt(state, clearance, lon64, lat64) * (1 - 1e-9) - d) / 2 - 2e-4;
      if (reach > 0) {
        if (stepDeg > 0) s += Math.floor(reach / stepDeg);
        continue;
      }
    }
    const lon = Math.fround(lon64);
    const lat = Math.fround(lat64);
    if (
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon + eps, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon - eps, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat + eps, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat - eps, hint))
    ) {
      return false;
    }
  }
  return true;
}

export function isPointInDrawnOcean(state: WorldState, pt: Point2D, hintCell: number): boolean {
  const x = Math.fround(pt[0]);
  const y = Math.fround(pt[1]);
  const eps = 3.5e-5;
  const landIdx = landmassIndexOf(state);
  if (!landIdx.empty) {
    if (
      isInsideDrawnLandmass(landIdx, x, y) ||
      isInsideDrawnLandmass(landIdx, x + eps, y) ||
      isInsideDrawnLandmass(landIdx, x - eps, y) ||
      isInsideDrawnLandmass(landIdx, x, y + eps) ||
      isInsideDrawnLandmass(landIdx, x, y - eps)
    ) {
      return false;
    }
  }
  const c = findNearestCell(state.mesh, x, y, hintCell);
  return (
    isOceanCell(state, c) &&
    isOceanCell(state, findNearestCell(state.mesh, x + eps, y, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x - eps, y, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x, y + eps, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x, y - eps, c))
  );
}

export interface ResolvedHarbor {
  /** Offshore point right at the settlement's drawn waterfront, strictly in ocean water. */
  seaPt: Point2D;
  /** Adjacent ocean cells reachable directly from `seaPt` without crossing land. */
  oceanCells: number[];
}

export function findSafeOceanCrossing(
  state: WorldState,
  u: number,
  v: number,
): Point2D | 'direct' | null {
  const spatial = getRouteSpatialCache(state);
  if (spatial.deepOcean[u] === 1 && spatial.deepOcean[v] === 1) {
    return 'direct';
  }
  const cache = spatial.oceanCrossings;
  const lo = Math.min(u, v);
  const hi = Math.max(u, v);
  const key = `${lo}:${hi}`;
  if (cache.has(key)) {
    return cache.get(key)!;
  }

  const { mesh } = state;
  const pLo: Point2D = [mesh.cellLon[lo]!, mesh.cellLat[lo]!];
  const pHi: Point2D = [mesh.cellLon[hi]!, mesh.cellLat[hi]!];
  const edge = getSharedVoronoiEdge(mesh, lo, hi);
  if (!edge) {
    cache.set(key, null);
    return null;
  }

  for (const alpha of [0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85, 0.08, 0.92]) {
    const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
    const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
    const blended: Point2D = [
      Math.fround(ex * 0.72 + (pLo[0] + pHi[0]) * 0.5 * 0.28),
      Math.fround(ey * 0.72 + (pLo[1] + pHi[1]) * 0.5 * 0.28),
    ];
    if (segmentStaysOcean(state, pLo, blended, lo) && segmentStaysOcean(state, blended, pHi, hi)) {
      cache.set(key, blended);
      return blended;
    }
    const raw: Point2D = [Math.fround(ex), Math.fround(ey)];
    if (segmentStaysOcean(state, pLo, raw, lo) && segmentStaysOcean(state, raw, pHi, hi)) {
      cache.set(key, raw);
      return raw;
    }
  }

  if (segmentStaysOcean(state, pLo, pHi, lo)) {
    cache.set(key, 'direct');
    return 'direct';
  }

  cache.set(key, null);
  return null;
}

export function pickSafeHarborPoint(
  state: WorldState,
  oceanCell: number,
  edge: ReturnType<typeof getSharedVoronoiEdge>,
): Point2D {
  const { mesh } = state;
  const center: Point2D = [mesh.cellLon[oceanCell]!, mesh.cellLat[oceanCell]!];
  if (!edge) return center;
  for (const wEdge of [0.9, 0.78, 0.65, 0.5, 0.35, 0.2]) {
    const cand: Point2D = [
      Math.fround(edge.midpoint[0] * wEdge + center[0] * (1 - wEdge)),
      Math.fround(edge.midpoint[1] * wEdge + center[1] * (1 - wEdge)),
    ];
    if (segmentStaysOcean(state, cand, center, oceanCell)) {
      return cand;
    }
  }
  return center;
}
