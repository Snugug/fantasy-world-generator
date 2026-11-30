// `isDryLandCell`, `isOceanCell`, `segmentStaysDryLand`, `findTerrainDeflectedLandCrossing`, `buildSafeLandCoordinates`, `RouteSearchScratch` and what goes with them.
import { type Point2D, sampleCentripetalCatmullRomSpans } from '../../spline.js';
import { findNearestCell, getSharedVoronoiEdge } from '../../voronoi-geom.js';
import { computeDryStepWaypoints } from '../smooth-single-road-chain-coords.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

export const DEG_TO_RAD = Math.PI / 180;

export function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

export function isOceanCell(state: WorldState, c: number): boolean {
  return state.cells.waterbodyId[c] === 0 && state.cells.elevationMeters[c]! < 0;
}

export function segmentStaysDryLand(
  state: WorldState,
  p0: Point2D,
  p1: Point2D,
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  const eps = 2.5e-5; // ~2.5m shoreline clearance so Float32 midpoint rounding never crosses into water
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = Math.fround(x0 + (x1 - x0) * t);
    const lat = Math.fround(y0 + (y1 - y0) * t);
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (!isDryLandCell(state, hint)) return false;
    if (s === 4 || s === 8 || s === 12) {
      if (
        !isDryLandCell(state, findNearestCell(state.mesh, lon + eps, lat, hint)) ||
        !isDryLandCell(state, findNearestCell(state.mesh, lon - eps, lat, hint)) ||
        !isDryLandCell(state, findNearestCell(state.mesh, lon, lat + eps, hint)) ||
        !isDryLandCell(state, findNearestCell(state.mesh, lon, lat - eps, hint))
      ) {
        return false;
      }
    }
  }
  return true;
}

export function findTerrainDeflectedLandCrossing(
  state: WorldState,
  u: number,
  v: number,
  pU: Point2D,
  pV: Point2D,
): Point2D | null {
  const { mesh, cells } = state;
  const edge = getSharedVoronoiEdge(mesh, u, v);
  if (!edge) return null;

  // Deflect away from water/peak circumcenters using exact triangle common neighbors (avoiding circumcenter ties)
  const sU = mesh.cellNeighborOffsets[u]!;
  const eU = mesh.cellNeighborOffsets[u + 1]!;
  const sV = mesh.cellNeighborOffsets[v]!;
  const eV = mesh.cellNeighborOffsets[v + 1]!;
  const basePairH = Math.max(0, cells.elevationMeters[u]!, cells.elevationMeters[v]!);
  let dry0 = true;
  let dry1 = true;
  let h0 = basePairH;
  let h1 = basePairH;

  for (let i = sU; i < eU; i++) {
    const w = mesh.cellNeighborIds[i]!;
    if (w === v) continue;
    let isCommon = false;
    for (let j = sV; j < eV; j++) {
      if (mesh.cellNeighborIds[j] === w) {
        isCommon = true;
        break;
      }
    }
    if (!isCommon) continue;
    const wx = mesh.cellLon[w]!;
    const wy = mesh.cellLat[w]!;
    const d0 = (wx - edge.v0[0]) ** 2 + (wy - edge.v0[1]) ** 2;
    const d1 = (wx - edge.v1[0]) ** 2 + (wy - edge.v1[1]) ** 2;
    const wDry = isDryLandCell(state, w);
    const wH = wDry ? Math.max(0, cells.elevationMeters[w]!) : 99_999;
    if (d0 <= d1) {
      dry0 = wDry;
      h0 = wH;
    } else {
      dry1 = wDry;
      h1 = wH;
    }
  }

  let preferredAlpha = 0.5;
  if (!dry0 && dry1) {
    preferredAlpha = 0.68;
  } else if (dry0 && !dry1) {
    preferredAlpha = 0.32;
  } else if (h0 > h1 + 220) {
    preferredAlpha = 0.78;
  } else if (h1 > h0 + 220) {
    preferredAlpha = 0.22;
  } else if (h0 > h1 + 55) {
    preferredAlpha = 0.65;
  } else if (h1 > h0 + 55) {
    preferredAlpha = 0.35;
  }

  const edgeWeight = Math.abs(h0 - h1) > 180 ? 0.86 : 0.72;
  const centerWeight = 1 - edgeWeight;
  const alphas = [preferredAlpha, 0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85];
  for (const alpha of alphas) {
    const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
    const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
    // Blend toward low-valley Voronoi vertex when bordering mountain cones, otherwise gentle midpoint curve
    const cand: Point2D = [
      Math.fround(ex * edgeWeight + (pU[0] + pV[0]) * 0.5 * centerWeight),
      Math.fround(ey * edgeWeight + (pU[1] + pV[1]) * 0.5 * centerWeight),
    ];
    if (segmentStaysDryLand(state, pU, cand, u) && segmentStaysDryLand(state, cand, pV, v)) {
      return cand;
    }
  }

  for (const alpha of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const cand: Point2D = [
      Math.fround(edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha),
      Math.fround(edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha),
    ];
    if (segmentStaysDryLand(state, pU, cand, u) && segmentStaysDryLand(state, cand, pV, v)) {
      return cand;
    }
  }

  if (segmentStaysDryLand(state, pU, pV, u)) {
    return null;
  }

  return [Math.fround(edge.midpoint[0]), Math.fround(edge.midpoint[1])];
}

export function buildSafeLandCoordinates(
  state: WorldState,
  cellPath: number[],
  fromSettlement: Settlement,
  toSettlement: Settlement,
): Float32Array {
  const { mesh } = state;
  const cellPt = (idx: number): Point2D => {
    if (idx === 0) return [Math.fround(fromSettlement.lon), Math.fround(fromSettlement.lat)];
    if (idx === cellPath.length - 1) {
      return [Math.fround(toSettlement.lon), Math.fround(toSettlement.lat)];
    }
    const c = cellPath[idx]!;
    return [mesh.cellLon[c]!, mesh.cellLat[c]!];
  };

  const anchors: Array<Point2D> = [cellPt(0)];
  const hints: number[] = [cellPath[0]!];

  for (let i = 0; i < cellPath.length - 1; i++) {
    const u = cellPath[i]!;
    const v = cellPath[i + 1]!;
    const pU = cellPt(i);
    const pV = cellPt(i + 1);
    const waypoints = computeDryStepWaypoints(state, u, v, pU, pV);
    if (waypoints) {
      for (const wp of waypoints) {
        anchors.push(wp.pt);
        hints.push(wp.hint);
      }
    }
    anchors.push(pV);
    hints.push(v);
  }

  // Smooth with centripetal Catmull-Rom (4 subdivisions per anchor span -> ~8 curve samples per cell step)
  const spans = sampleCentripetalCatmullRomSpans(anchors, 4);
  const out: number[] = [Math.fround(anchors[0]![0]), Math.fround(anchors[0]![1])];

  for (let k = 0; k < spans.length; k++) {
    const span = spans[k]!;
    const hint = hints[k]!;

    let spanDry = true;
    for (let s = 0; s < span.length - 1; s++) {
      const q0: Point2D = [Math.fround(span[s]![0]), Math.fround(span[s]![1])];
      const q1: Point2D = [Math.fround(span[s + 1]![0]), Math.fround(span[s + 1]![1])];
      if (!segmentStaysDryLand(state, q0, q1, hint)) {
        spanDry = false;
        break;
      }
    }

    if (spanDry) {
      for (let s = 1; s < span.length; s++) {
        out.push(Math.fround(span[s]![0]), Math.fround(span[s]![1]));
      }
    } else {
      // Safe per-span linear fallback along verified dry-land segment `[anchors[k], anchors[k+1]]`
      const a0 = anchors[k]!;
      const a1 = anchors[k + 1]!;
      if (segmentStaysDryLand(state, a0, a1, hint)) {
        for (let s = 1; s <= 4; s++) {
          const u = s / 4;
          out.push(
            Math.fround(a0[0] + (a1[0] - a0[0]) * u),
            Math.fround(a0[1] + (a1[1] - a0[1]) * u),
          );
        }
      } else {
        out.push(Math.fround(a1[0]), Math.fround(a1[1]));
      }
    }
  }

  return Float32Array.from(out);
}

export interface RouteSearchScratch {
  gScore: Float64Array;
  rawMeters: Float64Array;
  cameFrom: Int32Array;
  closed: Uint8Array;
  stamp: Uint32Array;
  gen: number;
  /** findMeshPath's straight way on from each cell to the goal, for the search whose `gen` is in `toGoalStamp` (made when first wanted). */
  toGoal?: Float64Array;
  toGoalStamp?: Uint32Array;
}

export function createRouteSearchScratch(cellCount: number): RouteSearchScratch {
  return {
    gScore: new Float64Array(cellCount),
    rawMeters: new Float64Array(cellCount),
    cameFrom: new Int32Array(cellCount),
    closed: new Uint8Array(cellCount),
    stamp: new Uint32Array(cellCount),
    gen: 0,
  };
}

export interface RouteSpatialCache {
  stamp: string;
  /** The values `stamp` is built from, compared without building the string on every call. */
  stampValues: readonly number[];
  oceanCrossings: Map<string, Point2D | 'direct' | null>;
  deepOcean: Uint8Array;
  deepDry: Uint8Array;
  isCoastalLand: Uint8Array;
  peakClass: Uint8Array;
  cellVisualElev: Float32Array;
  halfEdgeDistMeters: Float32Array;
  halfEdgeEffElev: Float32Array;
}

export const routeSpatialCache = new WeakMap<WorldState, RouteSpatialCache>();
