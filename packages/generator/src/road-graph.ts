import {
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized } from './det-geo.js';
import { detCos } from './det-math.js';
import { Delaunay } from 'd3-delaunay';
import { MinHeap } from './min-heap.js';
import { sampleCentripetalCatmullRomSpans, type Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

const DEG_TO_RAD = Math.PI / 180;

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

function findTerrainDeflectedLandCrossing(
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

const routeSpatialCache = new WeakMap<WorldState, RouteSpatialCache>();

let lastSpatialState: WorldState | null = null;
let lastSpatialCache: RouteSpatialCache | undefined;

/** Object.is for two numbers: equal, with +0 and -0 apart and NaN equal to NaN. */
function sameNumber(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : a !== a && b !== b;
}

export function getRouteSpatialCache(state: WorldState): RouteSpatialCache {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  // Asked for at every step of the road searches: the state last asked about is kept at hand, and
  // its stamp compared without Object.is (`sameNumber` is the same test).
  const cached = state === lastSpatialState ? lastSpatialCache : routeSpatialCache.get(state);
  if (cached) {
    const sv = cached.stampValues;
    if (
      sv[0] === n &&
      sameNumber(sv[1]!, mesh.cellLon[0] ?? 0) &&
      sameNumber(sv[2]!, mesh.cellLat[0] ?? 0) &&
      sameNumber(sv[3]!, mesh.cellLon[last] ?? 0) &&
      sameNumber(sv[4]!, mesh.cellLat[last] ?? 0) &&
      sameNumber(sv[5]!, cells.waterbodyId[0] ?? -2) &&
      sameNumber(sv[6]!, cells.waterbodyId[last] ?? -2)
    ) {
      lastSpatialState = state;
      lastSpatialCache = cached;
      return cached;
    }
  }
  const stampValues = [
    n,
    mesh.cellLon[0] ?? 0,
    mesh.cellLat[0] ?? 0,
    mesh.cellLon[last] ?? 0,
    mesh.cellLat[last] ?? 0,
    cells.waterbodyId[0] ?? -2,
    cells.waterbodyId[last] ?? -2,
  ];
  const stamp = stampValues.join(':');

  const ocean1Ring = new Uint8Array(n);
  const dry1Ring = new Uint8Array(n);
  const isCoastalLand = new Uint8Array(n);
  const peakClass = new Uint8Array(n);
  const cellVisualElev = new Float32Array(n);
  const halfEdgeDistMeters = new Float32Array(mesh.cellNeighborIds.length);
  for (let c = 0; c < n; c++) {
    const lonC = mesh.cellLon[c]!;
    const latC = mesh.cellLat[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      halfEdgeDistMeters[i] = haversineMeters(
        lonC,
        latC,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
    }

    if (isDryLandCell(state, c)) {
      const elev = cells.elevationMeters[c]!;
      let higherCount = 0;
      let drySum = 0;
      let dryCnt = 0;
      let minDryNbElev = Infinity;
      let maxDryNbElev = Math.max(0, elev);
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.waterbodyId[nb] === 0) {
          isCoastalLand[c] = 1;
        }
        const nbElev = cells.elevationMeters[nb]!;
        if (nbElev > elev) higherCount++;
        if (isDryLandCell(state, nb)) {
          drySum += nbElev;
          dryCnt++;
          if (nbElev < minDryNbElev) minDryNbElev = nbElev;
          if (nbElev > maxDryNbElev) maxDryNbElev = nbElev;
        }
      }
      cellVisualElev[c] = Math.max(elev, elev * 0.82 + maxDryNbElev * 0.18);
      if (elev >= 500) {
        const meanNbElev = dryCnt > 0 ? drySum / dryCnt : 0;
        const maxDrop = elev - (Number.isFinite(minDryNbElev) ? minDryNbElev : 0);
        if (higherCount === 0 && maxDrop >= 65) {
          peakClass[c] = 4;
        } else if (higherCount === 1 && (elev > meanNbElev + 55 || maxDrop >= 110)) {
          peakClass[c] = 3;
        } else if (higherCount >= 2 && elev <= meanNbElev + 25) {
          peakClass[c] = 1;
        } else {
          peakClass[c] = 2;
        }
      }
    }

    if (mesh.cellBoundaryFlags[c] !== 0) continue;
    if (isOceanCell(state, c)) {
      let ok = true;
      for (let i = s; i < e; i++) {
        if (!isOceanCell(state, mesh.cellNeighborIds[i]!)) {
          ok = false;
          break;
        }
      }
      if (ok) ocean1Ring[c] = 1;
    } else if (isDryLandCell(state, c)) {
      let ok = true;
      for (let i = s; i < e; i++) {
        if (!isDryLandCell(state, mesh.cellNeighborIds[i]!)) {
          ok = false;
          break;
        }
      }
      if (ok) dry1Ring[c] = 1;
    }
  }

  const halfEdgeEffElev = new Float32Array(mesh.cellNeighborIds.length);
  for (let c = 0; c < n; c++) {
    if (!isDryLandCell(state, c)) continue;
    const visC = cellVisualElev[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (!isDryLandCell(state, nb)) continue;
      const baseE = Math.max(visC, cellVisualElev[nb]!);
      let maxFlank = baseE;
      let minFlank = baseE;
      const sNb = mesh.cellNeighborOffsets[nb]!;
      const eNb = mesh.cellNeighborOffsets[nb + 1]!;
      for (let a = s; a < e; a++) {
        const w = mesh.cellNeighborIds[a]!;
        if (w === nb || !isDryLandCell(state, w)) continue;
        let common = false;
        for (let b = sNb; b < eNb; b++) {
          if (mesh.cellNeighborIds[b] === w) {
            common = true;
            break;
          }
        }
        if (!common) continue;
        const wElev = Math.max(0, cells.elevationMeters[w]!);
        if (wElev > maxFlank) maxFlank = wElev;
        if (wElev < minFlank) minFlank = wElev;
      }
      halfEdgeEffElev[i] = Math.max(baseE, baseE * 0.65 + maxFlank * 0.25 + minFlank * 0.1);
    }
  }

  const deepOcean = new Uint8Array(n);
  const deepDry = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (ocean1Ring[c] === 1) {
      let ok = true;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (ocean1Ring[mesh.cellNeighborIds[i]!] !== 1) {
          ok = false;
          break;
        }
      }
      if (ok) deepOcean[c] = 1;
    } else if (dry1Ring[c] === 1) {
      let ok = true;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        if (dry1Ring[mesh.cellNeighborIds[i]!] !== 1) {
          ok = false;
          break;
        }
      }
      if (ok) deepDry[c] = 1;
    }
  }

  const built: RouteSpatialCache = {
    stamp,
    stampValues,
    oceanCrossings: new Map(),
    deepOcean,
    deepDry,
    isCoastalLand,
    peakClass,
    cellVisualElev,
    halfEdgeDistMeters,
    halfEdgeEffElev,
  };
  routeSpatialCache.set(state, built);
  lastSpatialState = state;
  lastSpatialCache = built;
  return built;
}


/** Index into `mesh.cellNeighborIds` of the half-edge u → v; throws when u and v are not neighbours. */
export function halfEdgeIndex(state: WorldState, u: number, v: number): number {
  const { mesh } = state;
  for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
    if (mesh.cellNeighborIds[i] === v) return i;
  }
  throw new Error(`road-graph: cells ${u} and ${v} are not mesh neighbours`);
}

export function roadEdgeKey(u: number, v: number): string {
  return u < v ? `${u}:${v}` : `${v}:${u}`;
}

function segmentsProperlyCross2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const minABx = Math.min(ax, bx);
  const maxABx = Math.max(ax, bx);
  const minCDx = Math.min(cx, dx);
  const maxCDx = Math.max(cx, dx);
  if (maxABx < minCDx || maxCDx < minABx) return false;
  const minABy = Math.min(ay, by);
  const maxABy = Math.max(ay, by);
  const minCDy = Math.min(cy, dy);
  const maxCDy = Math.max(cy, dy);
  if (maxABy < minCDy || maxCDy < minABy) return false;

  const eps = 1e-8;
  if (
    (Math.abs(ax - cx) < eps && Math.abs(ay - cy) < eps) ||
    (Math.abs(ax - dx) < eps && Math.abs(ay - dy) < eps) ||
    (Math.abs(bx - cx) < eps && Math.abs(by - cy) < eps) ||
    (Math.abs(bx - dx) < eps && Math.abs(by - dy) < eps)
  ) {
    return false;
  }

  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

export interface SettlementEdge {
  a: Settlement;
  b: Settlement;
  dist: number;
}

export interface SettlementProximityGraph {
  urquhart: SettlementEdge[];
  delaunay: SettlementEdge[];
  neighborsById: Map<number, Settlement[]>;
}

/**
 * Builds the 2D cosine-corrected Delaunay triangulation and its Urquhart subgraph
 * (longest edge removed from each triangle) plus 1-ring Delaunay neighbor lists.
 */
export function computeDelaunayAndUrquhartEdges(
  nodes: readonly Settlement[],
  planetRadiusMeters: number,
): SettlementProximityGraph {
  const urquhart: SettlementEdge[] = [];
  const delaunay: SettlementEdge[] = [];
  const neighborsById = new Map<number, Settlement[]>();
  const count = nodes.length;
  if (count < 2) {
    return { urquhart, delaunay, neighborsById };
  }
  if (count === 2) {
    const a = nodes[0]!;
    const b = nodes[1]!;
    const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, planetRadiusMeters);
    const edge: SettlementEdge = a.id < b.id ? { a, b, dist } : { a: b, b: a, dist };
    urquhart.push(edge);
    delaunay.push(edge);
    neighborsById.set(a.id, [b]);
    neighborsById.set(b.id, [a]);
    return { urquhart, delaunay, neighborsById };
  }

  let latSum = 0;
  for (let i = 0; i < count; i++) latSum += nodes[i]!.lat;
  const cosLat = Math.max(0.15, detCos((latSum / count) * DEG_TO_RAD));

  const del = Delaunay.from(
    nodes,
    (s) => s.lon * cosLat,
    (s) => s.lat,
  );
  const pairKey = (i: number, j: number): string => (i < j ? `${i}:${j}` : `${j}:${i}`);
  const edgeMap = new Map<string, { i: number; j: number; dist: number }>();
  const droppedFromUrquhart = new Set<string>();

  const registerPair = (i: number, j: number): number => {
    const k = pairKey(i, j);
    const existing = edgeMap.get(k);
    if (existing) return existing.dist;
    const sa = nodes[i]!;
    const sb = nodes[j]!;
    const dist = haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, planetRadiusMeters);
    edgeMap.set(k, { i, j, dist });
    return dist;
  };

  const triangles = del.triangles;
  if (triangles.length >= 3) {
    for (let t = 0; t < triangles.length; t += 3) {
      const i0 = triangles[t]!;
      const i1 = triangles[t + 1]!;
      const i2 = triangles[t + 2]!;
      const d01 = registerPair(i0, i1);
      const d12 = registerPair(i1, i2);
      const d20 = registerPair(i2, i0);
      if (d01 >= d12 && d01 >= d20) {
        droppedFromUrquhart.add(pairKey(i0, i1));
      } else if (d12 >= d01 && d12 >= d20) {
        droppedFromUrquhart.add(pairKey(i1, i2));
      } else {
        droppedFromUrquhart.add(pairKey(i2, i0));
      }
    }
  } else {
    const hull = del.hull;
    for (let h = 0; h < hull.length - 1; h++) {
      registerPair(hull[h]!, hull[h + 1]!);
    }
  }

  const adjTemp = new Map<number, Array<{ s: Settlement; dist: number }>>();
  for (const [key, entry] of edgeMap.entries()) {
    const sa = nodes[entry.i]!;
    const sb = nodes[entry.j]!;
    const ordered: SettlementEdge =
      sa.id < sb.id ? { a: sa, b: sb, dist: entry.dist } : { a: sb, b: sa, dist: entry.dist };
    delaunay.push(ordered);
    if (!droppedFromUrquhart.has(key)) {
      urquhart.push(ordered);
    }
    let la = adjTemp.get(sa.id);
    if (!la) {
      la = [];
      adjTemp.set(sa.id, la);
    }
    la.push({ s: sb, dist: entry.dist });
    let lb = adjTemp.get(sb.id);
    if (!lb) {
      lb = [];
      adjTemp.set(sb.id, lb);
    }
    lb.push({ s: sa, dist: entry.dist });
  }

  const byDist = (x: SettlementEdge, y: SettlementEdge): number =>
    x.dist - y.dist || x.a.id - y.a.id || x.b.id - y.b.id;
  delaunay.sort(byDist);
  urquhart.sort(byDist);

  for (const [sid, list] of adjTemp.entries()) {
    list.sort((x, y) => x.dist - y.dist || x.s.id - y.s.id);
    neighborsById.set(
      sid,
      list.map((e) => e.s),
    );
  }
  return { urquhart, delaunay, neighborsById };
}

const ROAD_GRID_SIZE = 64;

export class PlanarRoadGraphState {
  readonly edges = new Set<string>();
  readonly nodes = new Set<number>();
  readonly nearRoadNodeCount: Uint8Array;
  readonly dryHalfEdge: Int8Array;
  readonly nodeNeighbors = new Map<number, Set<number>>();
  readonly nodeNeighborDists = new Map<number, Array<{ to: number; dist: number }>>();
  readonly segments: Array<{ u: number; v: number; ax: number; ay: number; bx: number; by: number }> = [];
  private readonly segBuckets: number[][];
  private readonly minNx: number;
  private readonly minNy: number;
  private readonly invSpanNx: number;
  private readonly invSpanNy: number;
  private segSeenTick = new Int32Array(256);
  private checkTick = 0;

  constructor(
    private readonly state: WorldState,
    readonly nodeNx: Float64Array,
    readonly nodeNy: Float64Array,
  ) {
    this.nearRoadNodeCount = new Uint8Array(state.mesh.cellCount);
    this.dryHalfEdge = new Int8Array(state.mesh.cellNeighborIds.length);
    this.segBuckets = Array.from({ length: ROAD_GRID_SIZE * ROAD_GRID_SIZE }, () => []);
    const { bounds } = state.meta;
    const [nx0, ny0] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
    const [nx1, ny1] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
    this.minNx = Math.min(nx0, nx1);
    this.minNy = Math.min(ny0, ny1);
    const spanX = Math.max(1e-6, Math.abs(nx1 - nx0));
    const spanY = Math.max(1e-6, Math.abs(ny1 - ny0));
    this.invSpanNx = ROAD_GRID_SIZE / spanX;
    this.invSpanNy = ROAD_GRID_SIZE / spanY;
  }

  private bucketCoordX(nx: number): number {
    const bx = Math.floor((nx - this.minNx) * this.invSpanNx);
    return bx < 0 ? 0 : bx >= ROAD_GRID_SIZE ? ROAD_GRID_SIZE - 1 : bx;
  }

  private bucketCoordY(ny: number): number {
    const by = Math.floor((ny - this.minNy) * this.invSpanNy);
    return by < 0 ? 0 : by >= ROAD_GRID_SIZE ? ROAD_GRID_SIZE - 1 : by;
  }

  addPath(cellPath: ReadonlyArray<number>): void {
    const { mesh } = this.state;
    for (const c of cellPath) {
      if (!this.nodes.has(c)) {
        this.nodes.add(c);
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = s; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (this.nearRoadNodeCount[nb]! < 255) this.nearRoadNodeCount[nb]!++;
        }
      }
    }
    for (let i = 0; i < cellPath.length - 1; i++) {
      const u = cellPath[i]!;
      const v = cellPath[i + 1]!;
      if (u === v) continue;
      const key = roadEdgeKey(u, v);
      if (this.edges.has(key)) continue;
      this.edges.add(key);
      this.edgeNumbers.add(u < v ? u * this.state.mesh.cellCount + v : v * this.state.mesh.cellCount + u);
      const ax = this.nodeNx[u]!;
      const ay = this.nodeNy[u]!;
      const bx = this.nodeNx[v]!;
      const by = this.nodeNy[v]!;
      const segIdx = this.segments.length;
      this.segments.push({ u, v, ax, ay, bx, by });
      if (segIdx >= this.segSeenTick.length) {
        const nextTick = new Int32Array(this.segSeenTick.length * 2);
        nextTick.set(this.segSeenTick);
        this.segSeenTick = nextTick;
      }
      const x0 = this.bucketCoordX(ax < bx ? ax : bx);
      const x1 = this.bucketCoordX(ax > bx ? ax : bx);
      const y0 = this.bucketCoordY(ay < by ? ay : by);
      const y1 = this.bucketCoordY(ay > by ? ay : by);
      for (let byCell = y0; byCell <= y1; byCell++) {
        const rowOffset = byCell * ROAD_GRID_SIZE;
        for (let bxCell = x0; bxCell <= x1; bxCell++) {
          this.segBuckets[rowOffset + bxCell]!.push(segIdx);
        }
      }
      let setU = this.nodeNeighbors.get(u);
      if (!setU) {
        setU = new Set<number>();
        this.nodeNeighbors.set(u, setU);
      }
      setU.add(v);
      let setV = this.nodeNeighbors.get(v);
      if (!setV) {
        setV = new Set<number>();
        this.nodeNeighbors.set(v, setV);
      }
      setV.add(u);

      const { mesh, meta } = this.state;
      const edgeDist = haversineMeters(
        mesh.cellLon[u]!,
        mesh.cellLat[u]!,
        mesh.cellLon[v]!,
        mesh.cellLat[v]!,
        meta.planetRadiusMeters,
      );
      let distU = this.nodeNeighborDists.get(u);
      if (!distU) {
        distU = [];
        this.nodeNeighborDists.set(u, distU);
      }
      distU.push({ to: v, dist: edgeDist });
      let distV = this.nodeNeighborDists.get(v);
      if (!distV) {
        distV = [];
        this.nodeNeighborDists.set(v, distV);
      }
      distV.push({ to: u, dist: edgeDist });
    }
  }

  /** `edges` again, as `low * cellCount + high`, for the crossing check (no key to build). Kept with `edges` in addPath. */
  private readonly edgeNumbers = new Set<number>();
  /** wouldCrossExisting's answers by `u * cellCount + v`, as `2 * segments then + (1 if it crossed)`: good until more road is laid. */
  private readonly crossKnown = new Map<number, number>();

  wouldCrossExisting(u: number, v: number): boolean {
    const knownKey = u * this.state.mesh.cellCount + v;
    const had = this.crossKnown.get(knownKey);
    const segmentsNow = this.segments.length;
    if (had !== undefined && had >> 1 === segmentsNow) return (had & 1) === 1;
    const crosses = this.crossesExisting(u, v);
    this.crossKnown.set(knownKey, segmentsNow * 2 + (crosses ? 1 : 0));
    return crosses;
  }

  private crossesExisting(u: number, v: number): boolean {
    if (this.edgeNumbers.has(u < v ? u * this.state.mesh.cellCount + v : v * this.state.mesh.cellCount + u)) return false;
    const ax = this.nodeNx[u]!;
    const ay = this.nodeNy[u]!;
    const bx = this.nodeNx[v]!;
    const by = this.nodeNy[v]!;
    const x0 = this.bucketCoordX(ax < bx ? ax : bx);
    const x1 = this.bucketCoordX(ax > bx ? ax : bx);
    const y0 = this.bucketCoordY(ay < by ? ay : by);
    const y1 = this.bucketCoordY(ay > by ? ay : by);
    const tick = ++this.checkTick;
    for (let byCell = y0; byCell <= y1; byCell++) {
      const rowOffset = byCell * ROAD_GRID_SIZE;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        const bucket = this.segBuckets[rowOffset + bxCell]!;
        for (let i = 0; i < bucket.length; i++) {
          const segIdx = bucket[i]!;
          if (this.segSeenTick[segIdx] === tick) continue;
          this.segSeenTick[segIdx] = tick;
          const seg = this.segments[segIdx]!;
          if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
          if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private findShortExistingSubpath(startC: number, goalC: number, maxHops: number): number[] | null {
    if (!this.nodes.has(startC) || !this.nodes.has(goalC)) return null;
    const prevMap = new Map<number, number>([[startC, -1]]);
    const depthMap = new Map<number, number>([[startC, 0]]);
    const queue: number[] = [startC];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const depth = depthMap.get(cur)!;
      if (cur === goalC) {
        const rev: number[] = [goalC];
        let p = prevMap.get(goalC)!;
        while (p !== -1) {
          rev.push(p);
          p = prevMap.get(p)!;
        }
        rev.reverse();
        return rev;
      }
      if (depth >= maxHops) continue;
      const nbs = this.nodeNeighbors.get(cur);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!prevMap.has(nb)) {
          prevMap.set(nb, cur);
          depthMap.set(nb, depth + 1);
          queue.push(nb);
        }
      }
    }
    return null;
  }

  hasShortExistingHopPath(startC: number, goalC: number, maxHops: number): boolean {
    return this.findShortExistingSubpath(startC, goalC, maxHops) !== null;
  }

  collapseShortBypassChords(
    cellPath: ReadonlyArray<number>,
    settlementCells: ReadonlySet<number>,
  ): number[] {
    if (this.edges.size === 0 || cellPath.length < 3) return cellPath.slice();
    const { mesh, meta } = this.state;
    const out: number[] = [];
    let i = 0;
    while (i < cellPath.length) {
      const u = cellPath[i]!;
      out.push(u);
      if (i === cellPath.length - 1) break;
      if (!this.nodes.has(u) || this.edges.has(roadEdgeKey(u, cellPath[i + 1]!))) {
        i++;
        continue;
      }
      let j = i + 1;
      let hasNewSettlement = false;
      while (j < cellPath.length && !this.nodes.has(cellPath[j]!) && j - i <= 8) {
        if (settlementCells.has(cellPath[j]!)) {
          hasNewSettlement = true;
          break;
        }
        j++;
      }
      if (
        !hasNewSettlement &&
        j < cellPath.length &&
        j - i <= 8 &&
        this.nodes.has(cellPath[j]!)
      ) {
        const existingSub = this.findShortExistingSubpath(u, cellPath[j]!, (j - i) + 2);
        if (existingSub && existingSub.length >= 2) {
          let chordLen = 0;
          for (let k = i; k < j; k++) {
            chordLen += haversineMeters(
              mesh.cellLon[cellPath[k]!]!,
              mesh.cellLat[cellPath[k]!]!,
              mesh.cellLon[cellPath[k + 1]!]!,
              mesh.cellLat[cellPath[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          let existLen = 0;
          for (let k = 0; k < existingSub.length - 1; k++) {
            existLen += haversineMeters(
              mesh.cellLon[existingSub[k]!]!,
              mesh.cellLat[existingSub[k]!]!,
              mesh.cellLon[existingSub[k + 1]!]!,
              mesh.cellLat[existingSub[k + 1]!]!,
              meta.planetRadiusMeters,
            );
          }
          if (existLen <= chordLen * 1.32) {
            for (let k = 1; k < existingSub.length - 1; k++) {
              out.push(existingSub[k]!);
            }
            i = j;
            continue;
          }
        }
      }
      i++;
    }
    return out;
  }
}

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

/**
 * A* over dry cells. `edgeCost` returns Infinity to forbid a step. Never crosses an
 * existing road segment except at a shared cell (uses roadGraph.wouldCrossExisting).
 * `minCostPerMeter` is the admissible heuristic scale (the lowest value `edgeCost`
 * can return per metre).
 */
export function findMeshPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  roadGraph: PlanarRoadGraphState,
  edgeCost: (u: number, v: number, halfEdgeIndex: number) => number,
  opts: { minCostPerMeter: number; maxRawMeters?: number; maxCost?: number; scratch?: RouteSearchScratch },
): MeshPathResult | null {
  const { meta, mesh } = state;
  // With `maxCost`, a step is dropped when its cost so far plus the (admissible) heuristic exceeds it,
  // so the search returns null when no path costs at most `maxCost`.
  const maxCost = opts.maxCost ?? Infinity;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const maxRawMeters = opts.maxRawMeters ?? Infinity;
  const spatial = getRouteSpatialCache(state);
  const activeScratch = opts.scratch ?? createRouteSearchScratch(mesh.cellCount);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters: scratchRawMeters, cameFrom, closed, stamp } = activeScratch;
  const toGoal = (activeScratch.toGoal ??= new Float64Array(mesh.cellCount));
  const toGoalStamp = (activeScratch.toGoalStamp ??= new Uint32Array(mesh.cellCount));
  const noSettlements: ReadonlyMap<number, Settlement> = new Map();

  stamp[startCell] = gen;
  gScore[startCell] = 0;
  scratchRawMeters[startCell] = 0;
  cameFrom[startCell] = -1;
  closed[startCell] = 0;

  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * opts.minCostPerMeter;

  while (open.size > 0) {
    const cur = open.pop()!.id;
    const curG = gScore[cur]!;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      return { path, cost: curG, rawMeters: scratchRawMeters[goalCell]! };
    }

    if (stamp[cur] === gen && closed[cur]) continue;
    stamp[cur] = gen;
    closed[cur] = 1;

    const curRaw = scratchRawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (stamp[nb] === gen && closed[nb]) continue;
      if (!isDryLandCell(state, nb)) continue;
      let dc = roadGraph.dryHalfEdge[i]!;
      if (dc === 0) {
        dc = hasDryCellCrossing(state, cur, nb, noSettlements) ? 1 : -1;
        roadGraph.dryHalfEdge[i] = dc;
      }
      if (dc < 0) continue;
      if (roadGraph.wouldCrossExisting(cur, nb)) continue;

      const tentativeRaw = curRaw + spatial.halfEdgeDistMeters[i]!;
      const nbLat = mesh.cellLat[nb]!;
      const nbLon = mesh.cellLon[nb]!;
      if (maxRawMeters < Infinity) {
        // The straight way on from a cell is the same from whichever neighbour it is reached: kept for this search.
        let remStraight: number;
        if (toGoalStamp[nb] === gen) remStraight = toGoal[nb]!;
        else {
          remStraight = haversineMeters(nbLon, nbLat, goalLon, goalLat, meta.planetRadiusMeters) * 0.985;
          toGoal[nb] = remStraight;
          toGoalStamp[nb] = gen;
        }
        if (tentativeRaw + remStraight > maxRawMeters) continue;
      }

      const stepCost = edgeCost(cur, nb, i);
      if (!Number.isFinite(stepCost)) continue;
      const tentativeG = curG + stepCost;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        const cosUpper = detCos(
          Math.min(89.9, Math.max(Math.abs(nbLat), Math.abs(goalLat))) * DEG_TO_RAD,
        );
        const h = Math.hypot((nbLon - goalLon) * cosUpper, nbLat - goalLat) * heuristicFactor;
        if (tentativeG + h > maxCost) continue;
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        scratchRawMeters[nb] = tentativeRaw;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

/**
 * Two-ring dry-land Voronoi hinterland of a settlement cell on the same landmass, plus the
 * count of its immediate neighbours that are open ocean.
 */
export function collectSettlementHinterland(
  state: WorldState,
  landComp: Int32Array,
  c0: number,
): { ring: Set<number>; coastalEdges: number } {
  const { mesh, cells } = state;
  const comp0 = landComp[c0]!;
  const ring = new Set<number>([c0]);
  const s1 = mesh.cellNeighborOffsets[c0]!;
  const e1 = mesh.cellNeighborOffsets[c0 + 1]!;
  let coastalEdges = 0;
  for (let i = s1; i < e1; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] === 0) coastalEdges++;
    if (landComp[nb] === comp0 && comp0 >= 0) {
      ring.add(nb);
      const s2 = mesh.cellNeighborOffsets[nb]!;
      const e2 = mesh.cellNeighborOffsets[nb + 1]!;
      for (let j = s2; j < e2; j++) {
        const nb2 = mesh.cellNeighborIds[j]!;
        if (landComp[nb2] === comp0) ring.add(nb2);
      }
    }
  }
  return { ring, coastalEdges };
}

export function computeDryLandComponents(state: WorldState): Int32Array {
  const { mesh } = state;
  const n = mesh.cellCount;
  const comp = new Int32Array(n).fill(-1);
  let nextComp = 0;

  for (let c = 0; c < n; c++) {
    if (comp[c] !== -1 || !isDryLandCell(state, c)) continue;
    const id = nextComp++;
    comp[c] = id;
    const queue = [c];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (comp[nb] === -1 && isDryLandCell(state, nb) && getSharedVoronoiEdge(mesh, cur, nb)) {
          comp[nb] = id;
          queue.push(nb);
        }
      }
    }
  }
  return comp;
}
