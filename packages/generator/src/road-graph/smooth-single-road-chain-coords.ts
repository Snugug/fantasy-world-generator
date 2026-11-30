// `computeDryStepWaypoints`, `hasDryCellCrossing`, `smoothSingleRoadChainCoords`, `riverThresholdFor`, `MeshPathResult`.
import type { Point2D } from '../spline.js';
import { getSharedVoronoiEdge } from '../voronoi-geom.js';
import { findTerrainDeflectedLandCrossing, getRouteSpatialCache, segmentStaysDryLand } from './get-route-spatial-cache.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

export function computeDryStepWaypoints(
  state: WorldState,
  u: number,
  v: number,
  pU: Point2D,
  pV: Point2D,
): Array<{ pt: Point2D; hint: number }> | null {
  // Canonicalize cell pair order so (u -> v) and (v -> u) ALWAYS produce the exact same dry crossing!
  if (u > v) {
    const rev = computeDryStepWaypoints(state, v, u, pV, pU);
    if (!rev) return null;
    return rev.slice().reverse();
  }

  const { mesh } = state;
  const edge = getSharedVoronoiEdge(mesh, u, v);
  if (!edge) return null;

  const via = findTerrainDeflectedLandCrossing(state, u, v, pU, pV);
  if (
    via &&
    segmentStaysDryLand(state, pU, via, u) &&
    segmentStaysDryLand(state, via, pU, u) &&
    segmentStaysDryLand(state, via, pV, v) &&
    segmentStaysDryLand(state, pV, via, v)
  ) {
    return [{ pt: via, hint: u }];
  }
  if (segmentStaysDryLand(state, pU, pV, u) && segmentStaysDryLand(state, pV, pU, v)) {
    return [];
  }

  const cU: Point2D = [Math.fround(mesh.cellLon[u]!), Math.fround(mesh.cellLat[u]!)];
  const cV: Point2D = [Math.fround(mesh.cellLon[v]!), Math.fround(mesh.cellLat[v]!)];
  const useCU =
    Math.hypot(cU[0] - pU[0], cU[1] - pU[1]) > 1e-5 &&
    segmentStaysDryLand(state, pU, cU, u) &&
    segmentStaysDryLand(state, cU, pU, u);
  const useCV =
    Math.hypot(cV[0] - pV[0], cV[1] - pV[1]) > 1e-5 &&
    segmentStaysDryLand(state, cV, pV, v) &&
    segmentStaysDryLand(state, pV, cV, v);
  const startA = useCU ? cU : pU;
  const endB = useCV ? cV : pV;

  if (segmentStaysDryLand(state, startA, endB, u) && segmentStaysDryLand(state, endB, startA, v)) {
    const out: Array<{ pt: Point2D; hint: number }> = [];
    if (useCU) out.push({ pt: cU, hint: u });
    if (useCV) out.push({ pt: cV, hint: v });
    return out;
  }

  for (const alpha of [
    0.5, 0.45, 0.55, 0.38, 0.62, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86, 0.08, 0.92,
  ]) {
    const cand: Point2D = [
      Math.fround(edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha),
      Math.fround(edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha),
    ];
    if (
      segmentStaysDryLand(state, startA, cand, u) &&
      segmentStaysDryLand(state, cand, startA, u) &&
      segmentStaysDryLand(state, cand, endB, v) &&
      segmentStaysDryLand(state, endB, cand, v)
    ) {
      const out: Array<{ pt: Point2D; hint: number }> = [];
      if (useCU) out.push({ pt: cU, hint: u });
      out.push({ pt: cand, hint: u });
      if (useCV) out.push({ pt: cV, hint: v });
      return out;
    }
  }
  return null;
}

export function hasDryCellCrossing(
  state: WorldState,
  u: number,
  v: number,
  settlementByCell: ReadonlyMap<number, Settlement>,
): boolean {
  const spatial = getRouteSpatialCache(state);
  if (
    spatial.deepDry[u] === 1 &&
    spatial.deepDry[v] === 1 &&
    !settlementByCell.has(u) &&
    !settlementByCell.has(v)
  ) {
    return true;
  }
  const { mesh } = state;
  const sU = settlementByCell.get(u);
  const sV = settlementByCell.get(v);
  const pU: Point2D = sU
    ? [Math.fround(sU.lon), Math.fround(sU.lat)]
    : [Math.fround(mesh.cellLon[u]!), Math.fround(mesh.cellLat[u]!)];
  const pV: Point2D = sV
    ? [Math.fround(sV.lon), Math.fround(sV.lat)]
    : [Math.fround(mesh.cellLon[v]!), Math.fround(mesh.cellLat[v]!)];
  return computeDryStepWaypoints(state, u, v, pU, pV) !== null;
}

export function smoothSingleRoadChainCoords(
  state: WorldState,
  chainCells: ReadonlyArray<number>,
  settlementByCell: ReadonlyMap<number, Settlement>,
): Point2D[] {
  const { mesh } = state;
  const nodePt = (c: number): Point2D => {
    const s = settlementByCell.get(c);
    if (s) return [Math.fround(s.lon), Math.fround(s.lat)];
    return [Math.fround(mesh.cellLon[c]!), Math.fround(mesh.cellLat[c]!)];
  };

  let pts: Point2D[] = [nodePt(chainCells[0]!)];
  let hints: number[] = [chainCells[0]!];

  for (let i = 0; i < chainCells.length - 1; i++) {
    const u = chainCells[i]!;
    const v = chainCells[i + 1]!;
    const pU = pts[pts.length - 1]!;
    const pV = nodePt(v);
    const waypoints = computeDryStepWaypoints(state, u, v, pU, pV);
    if (waypoints) {
      for (const wp of waypoints) {
        pts.push(wp.pt);
        hints.push(wp.hint);
      }
    }
    pts.push(pV);
    hints.push(v);
  }

  // 3-pass dry-land-verified Chaikin corner cutting: inductive invariant guarantees that
  // every segment in `nextPts` AND `(nextPts[last], pts[i+1])` stays strictly on dry land!
  for (let pass = 0; pass < 3; pass++) {
    if (pts.length < 3) break;
    const nextPts: Point2D[] = [pts[0]!];
    const nextHints: number[] = [hints[0]!];

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const hA = hints[i]!;
      const hB = hints[i + 1]!;
      const q: Point2D = [
        Math.fround(a[0] * 0.75 + b[0] * 0.25),
        Math.fround(a[1] * 0.75 + b[1] * 0.25),
      ];
      const r: Point2D = [
        Math.fround(a[0] * 0.25 + b[0] * 0.75),
        Math.fround(a[1] * 0.25 + b[1] * 0.75),
      ];

      if (i === 0) {
        if (
          segmentStaysDryLand(state, a, r, hA) &&
          segmentStaysDryLand(state, r, b, hB)
        ) {
          nextPts.push(r);
          nextHints.push(hB);
        }
      } else if (i === pts.length - 2) {
        const prevAccepted = nextPts[nextPts.length - 1]!;
        if (
          segmentStaysDryLand(state, prevAccepted, q, hA) &&
          segmentStaysDryLand(state, q, b, hB)
        ) {
          nextPts.push(q, b);
          nextHints.push(hA, hB);
        } else {
          nextPts.push(a, b);
          nextHints.push(hA, hB);
        }
      } else {
        const prevAccepted = nextPts[nextPts.length - 1]!;
        if (
          segmentStaysDryLand(state, prevAccepted, q, hA) &&
          segmentStaysDryLand(state, q, r, hA) &&
          segmentStaysDryLand(state, r, b, hB)
        ) {
          nextPts.push(q, r);
          nextHints.push(hA, hB);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      }
    }

    pts = nextPts;
    hints = nextHints;
  }

  const minCount = (chainCells.length - 1) * 4 + 1;
  let subGuard = 0;
  while (pts.length < minCount && pts.length >= 2 && subGuard++ < 4) {
    const exp: Point2D[] = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const mid: Point2D = [Math.fround((a[0] + b[0]) * 0.5), Math.fround((a[1] + b[1]) * 0.5)];
      if (
        segmentStaysDryLand(state, a, mid, chainCells[0]!) &&
        segmentStaysDryLand(state, mid, b, chainCells[0]!)
      ) {
        exp.push(mid, b);
      } else {
        exp.push(b);
      }
    }
    if (exp.length === pts.length) break;
    pts = exp;
  }
  return pts;
}

/** Runoff-flux threshold above which a cell counts as a river for road costing. */
export function riverThresholdFor(state: WorldState): number {
  return (
    Math.min(26, Math.max(11.5, 13.5 * Math.pow(state.mesh.cellCount / 4000, -0.1))) * 1.5
  );
}

export interface MeshPathResult {
  path: number[];
  cost: number;
  rawMeters: number;
}
