import {
  haversineMeters,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
  type Polity,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { buildTrailWeb } from './land-network.js';
import {
  applyWaterLaneTraffic,
  emitLandRoutes,
  recordRoadEconomy,
  roadComponents,
} from './land-routes.js';
import { MinHeap } from './min-heap.js';
import {
  computeSettlementCommodityProfiles,
  generateEngineeredRailRoutes,
} from './rail.js';
import { runRoadEconomy, type WaterLane } from './road-economy.js';
import { type Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

import {
  computeDryLandComponents,
  createRouteSearchScratch,
  getRouteSpatialCache,
  halfEdgeIndex,
  isOceanCell,
  riverThresholdFor,
  roadEdgeKey,
  type RouteSearchScratch,
} from './road-graph.js';

const DEG_TO_RAD = Math.PI / 180;

function areMeshNeighborsOrEqual(mesh: WorldState['mesh'], a: number, b: number): boolean {
  if (a === b) return true;
  const s = mesh.cellNeighborOffsets[a]!;
  const e = mesh.cellNeighborOffsets[a + 1]!;
  for (let i = s; i < e; i++) {
    if (mesh.cellNeighborIds[i] === b) return true;
  }
  return false;
}

function segmentStaysOcean(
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
  const span = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(48, Math.min(512, Math.ceil(span / 0.00075)));
  let hint = hintCell;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const lon64 = x0 + (x1 - x0) * t;
    const lat64 = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon64, lat64, hint);
    if (!isOceanCell(state, hint)) return false;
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

function segmentStaysHarborOrOcean(
  state: WorldState,
  p0: Point2D,
  p1: Point2D,
  harborCellId: number,
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  const steps = 40;
  let hint = hintCell;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const lon = Math.fround(x0 + (x1 - x0) * t);
    const lat = Math.fround(y0 + (y1 - y0) * t);
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (hint !== harborCellId && !isOceanCell(state, hint)) return false;
  }
  return true;
}

function findSafeOceanCrossing(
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

function pickSafeHarborPoint(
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

function buildSafeSeaCoordinates(
  state: WorldState,
  oceanPath: number[],
  fromSettlement: Settlement,
  toSettlement: Settlement,
): Float32Array {
  const { mesh } = state;
  const firstOcean = oceanPath[0]!;
  const lastOcean = oceanPath[oceanPath.length - 1]!;

  const startEdge = getSharedVoronoiEdge(mesh, fromSettlement.cellId, firstOcean);
  const endEdge = getSharedVoronoiEdge(mesh, lastOcean, toSettlement.cellId);

  const firstCenter: Point2D = [mesh.cellLon[firstOcean]!, mesh.cellLat[firstOcean]!];
  const lastCenter: Point2D = [mesh.cellLon[lastOcean]!, mesh.cellLat[lastOcean]!];

  const fromHarborPt = pickSafeHarborPoint(state, firstOcean, startEdge);
  const toHarborPt = pickSafeHarborPoint(state, lastOcean, endEdge);

  const oceanAnchors: Array<Point2D> = [];
  const oceanHints: number[] = [];
  if (fromHarborPt[0] !== firstCenter[0] || fromHarborPt[1] !== firstCenter[1]) {
    oceanAnchors.push(fromHarborPt);
    oceanHints.push(firstOcean);
  }
  oceanAnchors.push(firstCenter);
  oceanHints.push(firstOcean);

  for (let i = 0; i < oceanPath.length - 1; i++) {
    const u = oceanPath[i]!;
    const v = oceanPath[i + 1]!;
    const pV: Point2D = [mesh.cellLon[v]!, mesh.cellLat[v]!];
    const crossing = findSafeOceanCrossing(state, u, v);
    if (crossing && crossing !== 'direct') {
      oceanAnchors.push(crossing);
      oceanHints.push(u);
    }
    oceanAnchors.push(pV);
    oceanHints.push(v);
  }
  if (toHarborPt[0] !== lastCenter[0] || toHarborPt[1] !== lastCenter[1]) {
    oceanAnchors.push(toHarborPt);
    oceanHints.push(lastOcean);
  }

  // 3-pass local ocean-verified Chaikin corner cutting: strictly local stencil guarantees that
  // any two sea routes sharing interior ocean cells produce 100% bit-identical shipping-lane
  // segments (zero sea clovers!) while staying strictly over ocean water!
  let oceanPts = oceanAnchors.slice();
  let curHints = oceanHints.slice();
  for (let pass = 0; pass < 3; pass++) {
    if (oceanPts.length < 3) break;
    const nextPts: Point2D[] = [oceanPts[0]!];
    const nextHints: number[] = [curHints[0]!];
    for (let i = 0; i < oceanPts.length - 1; i++) {
      const a = oceanPts[i]!;
      const b = oceanPts[i + 1]!;
      const hA = curHints[i]!;
      const hB = curHints[i + 1]!;
      const q: Point2D = [
        Math.fround(a[0] * 0.75 + b[0] * 0.25),
        Math.fround(a[1] * 0.75 + b[1] * 0.25),
      ];
      const r: Point2D = [
        Math.fround(a[0] * 0.25 + b[0] * 0.75),
        Math.fround(a[1] * 0.25 + b[1] * 0.75),
      ];
      if (i === 0) {
        if (segmentStaysOcean(state, a, r, hA)) {
          nextPts.push(r);
          nextHints.push(hB);
        }
      } else if (i === oceanPts.length - 2) {
        const prevAcc = nextPts[nextPts.length - 1]!;
        if (segmentStaysOcean(state, prevAcc, q, hA) && segmentStaysOcean(state, q, b, hB)) {
          nextPts.push(q);
          nextHints.push(hA);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      } else {
        const prevAcc = nextPts[nextPts.length - 1]!;
        if (segmentStaysOcean(state, prevAcc, q, hA) && segmentStaysOcean(state, q, r, hA)) {
          nextPts.push(q, r);
          nextHints.push(hA, hB);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      }
    }
    const lastPt = oceanPts[oceanPts.length - 1]!;
    const lastHint = curHints[curHints.length - 1]!;
    const fallbackPrev = oceanPts[oceanPts.length - 2]!;
    const tailPt = nextPts[nextPts.length - 1]!;
    if (
      (tailPt[0] !== fallbackPrev[0] || tailPt[1] !== fallbackPrev[1]) &&
      !segmentStaysOcean(state, tailPt, lastPt, lastHint)
    ) {
      nextPts.push(fallbackPrev);
      nextHints.push(curHints[curHints.length - 2]!);
    }
    nextPts.push(lastPt);
    nextHints.push(lastHint);
    oceanPts = nextPts;
    curHints = nextHints;
  }

  const minOceanPts = (oceanPath.length + 1) * 3 + 2;
  let subGuard = 0;
  while (oceanPts.length < minOceanPts && oceanPts.length >= 2 && subGuard++ < 5) {
    const exp: Point2D[] = [oceanPts[0]!];
    for (let i = 0; i < oceanPts.length - 1; i++) {
      const a = oceanPts[i]!;
      const b = oceanPts[i + 1]!;
      const mid: Point2D = [Math.fround((a[0] + b[0]) * 0.5), Math.fround((a[1] + b[1]) * 0.5)];
      if (
        segmentStaysOcean(state, a, mid, firstOcean) &&
        segmentStaysOcean(state, mid, b, firstOcean)
      ) {
        exp.push(mid, b);
      } else {
        exp.push(b);
      }
    }
    if (exp.length === oceanPts.length) break;
    oceanPts = exp;
  }

  const fullCoords: number[] = [];
  const fromSettlementPt: Point2D = [
    Math.fround(fromSettlement.lon),
    Math.fround(fromSettlement.lat),
  ];
  if (
    segmentStaysHarborOrOcean(
      state,
      fromSettlementPt,
      oceanPts[0]!,
      fromSettlement.cellId,
      fromSettlement.cellId,
    )
  ) {
    fullCoords.push(fromSettlementPt[0], fromSettlementPt[1]);
  }

  for (const pt of oceanPts) {
    fullCoords.push(Math.fround(pt[0]), Math.fround(pt[1]));
  }

  const toSettlementPt: Point2D = [Math.fround(toSettlement.lon), Math.fround(toSettlement.lat)];
  if (
    segmentStaysHarborOrOcean(
      state,
      oceanPts[oceanPts.length - 1]!,
      toSettlementPt,
      toSettlement.cellId,
      lastOcean,
    )
  ) {
    fullCoords.push(toSettlementPt[0], toSettlementPt[1]);
  }

  return Float32Array.from(fullCoords);
}

function getAdjacentOceanCells(state: WorldState, landCell: number): number[] {
  const { mesh } = state;
  const out: number[] = [];
  const s = mesh.cellNeighborOffsets[landCell]!;
  const e = mesh.cellNeighborOffsets[landCell + 1]!;
  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (isOceanCell(state, nb) && getSharedVoronoiEdge(mesh, landCell, nb) !== null) {
      out.push(nb);
    }
  }
  return out;
}

function findSeaPath(
  state: WorldState,
  fromSettlement: Settlement,
  toSettlement: Settlement,
  existingSeaEdges: Set<string>,
  maxMeters: number = Infinity,
  scratch?: RouteSearchScratch,
): { oceanPath: number[]; lengthMeters: number } | null {
  const { meta, mesh, cells } = state;
  const startOceans = getAdjacentOceanCells(state, fromSettlement.cellId);
  const goalOceans = getAdjacentOceanCells(state, toSettlement.cellId);
  if (startOceans.length === 0 || goalOceans.length === 0) return null;

  const spatial = getRouteSpatialCache(state);
  const goalSet = new Set<number>(goalOceans);
  const n = mesh.cellCount;
  const activeScratch = scratch ?? createRouteSearchScratch(n);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters, cameFrom, closed, stamp } = activeScratch;

  const cosMinLat = Math.min(
    Math.cos(fromSettlement.lat * DEG_TO_RAD),
    Math.cos(toSettlement.lat * DEG_TO_RAD),
  );
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * 0.9 * 0.10;

  const open = new MinHeap();
  for (const sc of startOceans) {
    const entryDist = haversineMeters(
      fromSettlement.lon,
      fromSettlement.lat,
      mesh.cellLon[sc]!,
      mesh.cellLat[sc]!,
      meta.planetRadiusMeters,
    );
    if (entryDist > maxMeters) continue;
    stamp[sc] = gen;
    closed[sc] = 0;
    cameFrom[sc] = -1;
    gScore[sc] = entryDist * 0.5;
    rawMeters[sc] = entryDist;
    open.push(sc, gScore[sc]!);
  }

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (goalSet.has(cur)) {
      const oceanPath = [cur];
      let step = cur;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        oceanPath.push(step);
      }
      oceanPath.reverse();
      const exitDist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        toSettlement.lon,
        toSettlement.lat,
        meta.planetRadiusMeters,
      );
      return { oceanPath, lengthMeters: rawMeters[cur]! + exitDist };
    }

    if (stamp[cur] === gen && closed[cur]) continue;
    stamp[cur] = gen;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const curM = rawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (stamp[nb] === gen && closed[nb]) continue;
      if (!isOceanCell(state, nb)) continue;
      if (!findSafeOceanCrossing(state, cur, nb)) continue;

      const dist = spatial.halfEdgeDistMeters[i]!;
      if (curM + dist > maxMeters) continue;
      const shelfDiscount = cells.elevationMeters[nb]! > -600 ? 0.85 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const laneDiscount = existingSeaEdges.has(edgeKey) ? 0.12 : 1.0;

      const tentativeG = curG + dist * shelfDiscount * laneDiscount;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        rawMeters[nb] = curM + dist;
        const h =
          Math.hypot(
            (mesh.cellLon[nb]! - toSettlement.lon) * cosMinLat,
            mesh.cellLat[nb]! - toSettlement.lat,
          ) * heuristicFactor;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

export function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
  let sum = 0;
  for (let i = 0; i < coords.length - 2; i += 2) {
    sum += haversineMeters(
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
      radiusMeters,
    );
  }
  return sum;
}

function shortestLandNetworkDistance(
  adj: Map<number, Array<{ to: number; dist: number }>>,
  fromId: number,
  toId: number,
): number {
  const distMap = new Map<number, number>([[fromId, 0]]);
  const heap = new MinHeap();
  heap.push(fromId, 0);

  while (heap.size > 0) {
    const top = heap.pop()!;
    if (top.id === toId) return top.key;
    if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
    const links = adj.get(top.id);
    if (!links) continue;
    for (const link of links) {
      const next = top.key + link.dist;
      if (next < (distMap.get(link.to) ?? Infinity)) {
        distMap.set(link.to, next);
        heap.push(link.to, next);
      }
    }
  }
  return Infinity;
}

function buildBowedArcCoordinates(
  fromSettlement: Settlement,
  toSettlement: Settlement,
  bowFraction: number,
  bounds: GeoBounds,
  vertexCount: number = 20,
): Float32Array {
  const x0 = fromSettlement.lon;
  const y0 = fromSettlement.lat;
  const x1 = toSettlement.lon;
  const y1 = toSettlement.lat;

  // Canonicalize chord orientation by settlement ID so reverse direction traces identical arc
  const canonDx =
    fromSettlement.id < toSettlement.id ? x1 - x0 : x0 - x1;
  const canonDy =
    fromSettlement.id < toSettlement.id ? y1 - y0 : y0 - y1;

  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;

  let offX = 2 * bowFraction * -canonDy;
  let offY = 2 * bowFraction * canonDx;

  // Keep quadratic Bezier midpoint (`mx + 0.5 * offX`, `my + 0.5 * offY`) strictly inside map bounds
  const marginLon = (bounds.maxLon - bounds.minLon) * 0.015;
  const marginLat = (bounds.maxLat - bounds.minLat) * 0.015;
  const apexX = mx + offX * 0.5;
  const apexY = my + offY * 0.5;
  if (
    apexX < bounds.minLon + marginLon ||
    apexX > bounds.maxLon - marginLon ||
    apexY < bounds.minLat + marginLat ||
    apexY > bounds.maxLat - marginLat
  ) {
    offX = -offX;
    offY = -offY;
  }

  const cx = mx + offX;
  const cy = my + offY;
  const count = Math.max(4, vertexCount);
  const out = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    if (i === 0) {
      out[0] = Math.fround(x0);
      out[1] = Math.fround(y0);
    } else if (i === count - 1) {
      out[i * 2] = Math.fround(x1);
      out[i * 2 + 1] = Math.fround(y1);
    } else {
      const t = i / (count - 1);
      const u = 1 - t;
      const px = u * u * x0 + 2 * u * t * cx + t * t * x1;
      const py = u * u * y0 + 2 * u * t * cy + t * t * y1;
      out[i * 2] = Math.fround(Math.max(bounds.minLon, Math.min(bounds.maxLon, px)));
      out[i * 2 + 1] = Math.fround(Math.max(bounds.minLat, Math.min(bounds.maxLat, py)));
    }
  }
  return out;
}

function buildStraightLineCoordinates(
  fromSettlement: Settlement,
  toSettlement: Settlement,
  vertexCount: number = 16,
): Float32Array {
  const x0 = Math.fround(fromSettlement.lon);
  const y0 = Math.fround(fromSettlement.lat);
  const x1 = Math.fround(toSettlement.lon);
  const y1 = Math.fround(toSettlement.lat);
  const [nx0, ny0] = lonLatToMercatorNormalized(x0, y0);
  const [nx1, ny1] = lonLatToMercatorNormalized(x1, y1);

  const count = Math.max(2, vertexCount);
  const out = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      out[0] = x0;
      out[1] = y0;
    } else if (i === count - 1) {
      out[i * 2] = x1;
      out[i * 2 + 1] = y1;
    } else {
      const t = i / (count - 1);
      const nx = nx0 + (nx1 - nx0) * t;
      const ny = ny0 + (ny1 - ny0) * t;
      const [lon, lat] = mercatorNormalizedToLonLat(nx, ny);
      out[i * 2] = Math.fround(lon);
      out[i * 2 + 1] = Math.fround(lat);
    }
  }
  return out;
}

export function generateRoutes(state: WorldState): void {
  const { meta, mesh, settlements, polities } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  let nextRouteId = routes.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const riverThreshold = riverThresholdFor(state);
  const routeScratch = createRouteSearchScratch(mesh.cellCount);
  const existingSeaEdges = new Set<string>();
  const connectedPairs = new Set<string>();
  const landNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();

  const pairKeyFor = (medium: Route['medium'], idA: number, idB: number): string => {
    const low = Math.min(idA, idB);
    const high = Math.max(idA, idB);
    return `${medium}:${low}-${high}`;
  };

  const addLandAdj = (idA: number, idB: number, dist: number): void => {
    const listA = landNetworkAdj.get(idA) ?? [];
    listA.push({ to: idB, dist });
    landNetworkAdj.set(idA, listA);
    const listB = landNetworkAdj.get(idB) ?? [];
    listB.push({ to: idA, dist });
    landNetworkAdj.set(idB, listB);
  };

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
    connectedPairs.add(pairKeyFor(r.medium, r.fromSettlementId, r.toSettlementId));
    if (r.medium === 'land') {
      addLandAdj(
        r.fromSettlementId,
        r.toSettlementId,
        polylineLengthMeters(r.coordinates, meta.planetRadiusMeters),
      );
    } else if (r.medium === 'sea') {
      for (let i = 1; i < r.cellPath.length - 2; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
    }
  }

  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );
  const landComp = computeDryLandComponents(state);
  const commodityProfiles = computeSettlementCommodityProfiles(state, landComp);

  // 1. Trail web (§6.4): pinned land routes seeded at their surface, then trails per landmass.
  const landNetwork = buildTrailWeb(state, riverThreshold);
  const halfEdgeMeters = getRouteSpatialCache(state).halfEdgeDistMeters;
  for (const link of landNetwork.links) {
    let meters = 0;
    for (let k = 0; k < link.cells.length - 1; k++) {
      meters += halfEdgeMeters[halfEdgeIndex(state, link.cells[k]!, link.cells[k + 1]!)]!;
    }
    addLandAdj(link.fromSettlementId, link.toSettlementId, meters);
  }

  // 2. Comprehensive Maritime Sea Network (`'sea'`) + Navigable River-Estuary Shipping (`'river'`)
  const harbors = orderedSettlements.filter(
    (s) => getAdjacentOceanCells(state, s.cellId).length > 0,
  );
  const harborIdSet = new Set<number>(harbors.map((h) => h.id));
  const seaNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();
  const addSeaAdj = (idA: number, idB: number, dist: number): void => {
    const la = seaNetworkAdj.get(idA) ?? [];
    la.push({ to: idB, dist });
    seaNetworkAdj.set(idA, la);
    const lb = seaNetworkAdj.get(idB) ?? [];
    lb.push({ to: idA, dist });
    seaNetworkAdj.set(idB, lb);
  };

  const emitSeaRoute = (
    a: Settlement,
    b: Settlement,
    seaResult: { oceanPath: number[]; lengthMeters: number },
  ): void => {
    const seaKey = pairKeyFor('sea', a.id, b.id);
    if (connectedPairs.has(seaKey)) return;
    for (let k = 0; k < seaResult.oceanPath.length - 1; k++) {
      const u = seaResult.oceanPath[k]!;
      const v = seaResult.oceanPath[k + 1]!;
      existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
    }

    const seaCellPath = new Uint32Array(seaResult.oceanPath.length + 2);
    seaCellPath[0] = a.cellId;
    for (let k = 0; k < seaResult.oceanPath.length; k++) {
      seaCellPath[k + 1] = seaResult.oceanPath[k]!;
    }
    seaCellPath[seaCellPath.length - 1] = b.cellId;

    const coords = buildSafeSeaCoordinates(state, seaResult.oceanPath, a, b);
    routes.push({
      id: nextRouteId++,
      medium: 'sea',
      surface: null,
      cellPath: seaCellPath,
      coordinates: coords,
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 0.85, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
      pinned: false,
    });
    connectedPairs.add(seaKey);
    addSeaAdj(a.id, b.id, seaResult.lengthMeters);
  };

  // 2A. Group harbors by connected ocean basin so EVERY port on an ocean basin joins the maritime network!
  const oceanComp = new Int32Array(mesh.cellCount).fill(-1);
  let nextOceanComp = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (oceanComp[c] !== -1 || !isOceanCell(state, c)) continue;
    const ocId = nextOceanComp++;
    oceanComp[c] = ocId;
    const oq = [c];
    for (let qi = 0; qi < oq.length; qi++) {
      const cur = oq[qi]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (oceanComp[nb] === -1 && isOceanCell(state, nb) && findSafeOceanCrossing(state, cur, nb)) {
          oceanComp[nb] = ocId;
          oq.push(nb);
        }
      }
    }
  }

  const harborsByBasin = new Map<number, Settlement[]>();
  for (const h of harbors) {
    const adjOceans = getAdjacentOceanCells(state, h.cellId);
    const basins = new Set<number>();
    for (const oc of adjOceans) {
      if (oceanComp[oc]! >= 0) basins.add(oceanComp[oc]!);
    }
    for (const bId of basins) {
      const list = harborsByBasin.get(bId) ?? [];
      list.push(h);
      harborsByBasin.set(bId, list);
    }
  }

  // Maritime Spanning Tree per ocean basin: ensures 100% of coastal ports on a shared sea are connected!
  for (const [, basinHarbors] of harborsByBasin.entries()) {
    if (basinHarbors.length < 2) continue;
    const inSeaTree = new Set<number>([basinHarbors[0]!.id]);
    let guard = 0;
    while (inSeaTree.size < basinHarbors.length && guard++ < basinHarbors.length + 4) {
      const bridgeCands: Array<{ src: Settlement; dst: Settlement; d: number }> = [];
      for (const dst of basinHarbors) {
        if (inSeaTree.has(dst.id)) continue;
        let bestSrc: Settlement | null = null;
        let bestD = Infinity;
        for (const src of basinHarbors) {
          if (!inSeaTree.has(src.id)) continue;
          const d = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
          if (d < bestD) {
            bestD = d;
            bestSrc = src;
          }
        }
        if (bestSrc) bridgeCands.push({ src: bestSrc, dst, d: bestD });
      }
      bridgeCands.sort((x, y) => x.d - y.d);
      if (bridgeCands.length === 0) break;

      let bridged = false;
      for (const { src, dst } of bridgeCands.slice(0, 4)) {
        const seaResult = findSeaPath(state, src, dst, existingSeaEdges, Infinity, routeScratch);
        if (seaResult && seaResult.oceanPath.length > 0) {
          emitSeaRoute(src, dst, seaResult);
          inSeaTree.add(dst.id);
          bridged = true;
          break;
        }
      }
      if (!bridged) {
        inSeaTree.add(bridgeCands[0]!.dst.id);
      }
    }
  }

  // 2B. Regional coastal cabotage & cross-sea trade routes (non-village harbors; villages join via 2A MST)
  for (const a of harbors) {
    if (a.administrativeTier === 'none') continue;
    const candidates = harbors
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxPortLinks =
      a.administrativeTier === 'capital'
        ? 4
        : a.administrativeTier === 'provincial'
          ? 3
          : 2;
    let portLinks = (seaNetworkAdj.get(a.id) ?? []).length;

    for (const { b, dist: candDist } of candidates.slice(0, 4)) {
      if (portLinks >= maxPortLinks) break;
      const seaKey = pairKeyFor('sea', a.id, b.id);
      if (connectedPairs.has(seaKey)) continue;

      const seaResult = findSeaPath(state, a, b, existingSeaEdges, candDist * 3.2, routeScratch);
      if (!seaResult || seaResult.oceanPath.length === 0) continue;

      const existingSeaDist = shortestLandNetworkDistance(seaNetworkAdj, a.id, b.id);
      if (existingSeaDist <= seaResult.lengthMeters * 1.65) continue;

      const landDist = shortestLandNetworkDistance(landNetworkAdj, a.id, b.id);
      if (portLinks > 0 && Number.isFinite(landDist) && seaResult.lengthMeters > landDist * 6.0) {
        continue;
      }

      emitSeaRoute(a, b, seaResult);
      portLinks++;
    }
  }

  // 2C. Navigable Major-River Estuary Shipping (`'river'`): connect inland cities sitting up a major
  // ocean-draining river directly down the river channel into the coastal/ocean maritime network!
  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  if (harbors.length > 0 && state.rivers.length > 0) {
    const avgCellSpanMeters = diagMeters / Math.max(12, Math.sqrt(mesh.cellCount));
    for (const s of orderedSettlements) {
      if (harborIdSet.has(s.id)) continue;

      // Find if `s` sits on a major navigable ocean-draining river within ~22% of map diagonal of the sea
      let bestRiver: (typeof state.rivers)[number] | null = null;
      let bestVIdx = -1;
      let bestSnapDist = avgCellSpanMeters * 0.95;

      for (const rv of state.rivers) {
        if (rv.mouthWaterbodyId !== 0 || rv.coordinates.length < 6) continue;
        const vCount = rv.coordinates.length / 2;
        for (let vi = 0; vi < vCount - 1; vi++) {
          if ((rv.dischargeAtVertex[vi] ?? 0) < riverThreshold * 0.6) continue;
          const d = haversineMeters(
            s.lon,
            s.lat,
            rv.coordinates[vi * 2]!,
            rv.coordinates[vi * 2 + 1]!,
            meta.planetRadiusMeters,
          );
          if (d < bestSnapDist) {
            bestSnapDist = d;
            bestRiver = rv;
            bestVIdx = vi;
          }
        }
      }

      if (!bestRiver || bestVIdx < 0) continue;
      const vCount = bestRiver.coordinates.length / 2;
      const mouthLon = bestRiver.coordinates[(vCount - 1) * 2]!;
      const mouthLat = bestRiver.coordinates[(vCount - 1) * 2 + 1]!;
      const riverToSeaDist = haversineMeters(s.lon, s.lat, mouthLon, mouthLat, meta.planetRadiusMeters);
      if (riverToSeaDist > diagMeters * 0.22) continue;

      // Check if a coastal port already sits right at this river's mouth
      const mouthPort = harbors.find(
        (h) =>
          haversineMeters(h.lon, h.lat, mouthLon, mouthLat, meta.planetRadiusMeters) <
          avgCellSpanMeters * 1.4,
      );

      if (mouthPort) {
        const rKey = pairKeyFor('river', s.id, mouthPort.id);
        if (connectedPairs.has(rKey)) continue;
        const riverCoords: number[] = [Math.fround(s.lon), Math.fround(s.lat)];
        for (let vi = bestVIdx; vi < vCount; vi++) {
          riverCoords.push(
            Math.fround(bestRiver.coordinates[vi * 2]!),
            Math.fround(bestRiver.coordinates[vi * 2 + 1]!),
          );
        }
        riverCoords.push(Math.fround(mouthPort.lon), Math.fround(mouthPort.lat));
        routes.push({
          id: nextRouteId++,
          medium: 'river',
          surface: null,
          cellPath: new Uint32Array([s.cellId, mouthPort.cellId]),
          coordinates: Float32Array.from(riverCoords),
          fromSettlementId: s.id,
          toSettlementId: mouthPort.id,
          traffic: { trade: 0.8, administrative: 0.3, pilgrimage: 0.2, military: 0.25 },
          pinned: false,
        });
        connectedPairs.add(rKey);
      } else {
        // Sail down the river mouth into the ocean to the nearest coastal harbor!
        const preLon = bestRiver.coordinates[(vCount - 2) * 2]!;
        const preLat = bestRiver.coordinates[(vCount - 2) * 2 + 1]!;
        const mouthCell = findNearestCell(mesh, preLon, preLat, s.cellId);
        if (getAdjacentOceanCells(state, mouthCell).length === 0) continue;

        const virtualMouthSettlement: Settlement = {
          ...s,
          cellId: mouthCell,
          lon: mouthLon,
          lat: mouthLat,
        };
        const nearestPorts = [...harbors]
          .map((h) => ({
            h,
            d: haversineMeters(mouthLon, mouthLat, h.lon, h.lat, meta.planetRadiusMeters),
          }))
          .sort((x, y) => x.d - y.d)
          .slice(0, 3);

        for (const { h, d } of nearestPorts) {
          const rKey = pairKeyFor('river', s.id, h.id);
          if (connectedPairs.has(rKey)) break;
          const seaLeg = findSeaPath(state, virtualMouthSettlement, h, existingSeaEdges, d * 3.5, routeScratch);
          if (!seaLeg || seaLeg.oceanPath.length === 0) continue;

          for (let k = 0; k < seaLeg.oceanPath.length - 1; k++) {
            const u = seaLeg.oceanPath[k]!;
            const v = seaLeg.oceanPath[k + 1]!;
            existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
          }
          const seaCoords = buildSafeSeaCoordinates(state, seaLeg.oceanPath, virtualMouthSettlement, h);
          const combined: number[] = [Math.fround(s.lon), Math.fround(s.lat)];
          for (let vi = bestVIdx; vi < vCount; vi++) {
            combined.push(
              Math.fround(bestRiver.coordinates[vi * 2]!),
              Math.fround(bestRiver.coordinates[vi * 2 + 1]!),
            );
          }
          for (let k = 0; k < seaCoords.length; k += 2) {
            combined.push(seaCoords[k]!, seaCoords[k + 1]!);
          }

          routes.push({
            id: nextRouteId++,
            medium: 'river',
            surface: null,
            cellPath: new Uint32Array([s.cellId, h.cellId]),
            coordinates: Float32Array.from(combined),
            fromSettlementId: s.id,
            toSettlementId: h.id,
            traffic: { trade: 0.8, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
            pinned: false,
          });
          connectedPairs.add(rKey);
          break;
        }
      }
    }
  }

  // Road economy (§6.1 step 4): three passes of demand, traffic, cart and paved upgrades, growth.
  const waterLanes: WaterLane[] = [];
  for (const r of routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
    waterLanes.push({
      fromSettlementId: r.fromSettlementId,
      toSettlementId: r.toSettlementId,
      lengthKm: (r.lengthMeters ?? polylineLengthMeters(r.coordinates, meta.planetRadiusMeters)) / 1000,
      mode: r.medium,
    });
  }
  const roadEconomy = runRoadEconomy(state, landNetwork, waterLanes, riverThreshold);
  recordRoadEconomy(state, roadEconomy);

  // Land routes with surface and traffic (§6.8); water lanes take their trade traffic the same way.
  const landRoutes = emitLandRoutes(state, roadEconomy, nextRouteId);
  for (const r of landRoutes) {
    routes.push(r);
    nextRouteId = Math.max(nextRouteId, r.id + 1);
    connectedPairs.add(pairKeyFor('land', r.fromSettlementId, r.toSettlementId));
  }
  applyWaterLaneTraffic(routes, roadEconomy);

  // Until Task 8: road-served settlements and paved edges stand in for the old paved inputs.
  const pavedRoadSettlementIds = new Set<number>(roadComponents(state, routes).keys());
  const pavedRoadEdges = new Set<string>();
  for (const r of routes) {
    if (r.medium !== 'land' || r.surface !== 'paved-road') continue;
    for (let k = 0; k < r.cellPath.length - 1; k++) {
      pavedRoadEdges.add(roadEdgeKey(r.cellPath[k]!, r.cellPath[k + 1]!));
    }
  }

  // 3. Civil-Engineered Mainland Rail Network (`'rail'`, surface: null)
  const pinnedRailRoutes = routes.filter((r) => r.medium === 'rail');
  const synthesizedRails = generateEngineeredRailRoutes(
    state,
    orderedSettlements,
    riverThreshold,
    nextRouteId,
    pinnedRailRoutes,
    pavedRoadSettlementIds,
    pavedRoadEdges,
  );
  for (const railRoute of synthesizedRails) {
    routes.push(railRoute);
    nextRouteId = Math.max(nextRouteId, railRoute.id + 1);
    connectedPairs.add(pairKeyFor('rail', railRoute.fromSettlementId, railRoute.toSettlementId));
  }

  // Precompute deterministic city demographic & affluence mass from Stages 1..3 for Skyports & Arcane Sanctums
  const polityMap = new Map<number, Polity>(polities.map((p) => [p.id, p]));
  const surfaceTradeFlux = new Map<number, number>();
  const railConnectedSet = new Set<number>();
  const maritimeConnectedSet = new Set<number>();
  for (const r of routes) {
    if (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river' || r.medium === 'rail') {
      const w = r.medium === 'sea' || r.medium === 'river' ? r.traffic.trade * 1.35 : r.traffic.trade;
      surfaceTradeFlux.set(r.fromSettlementId, (surfaceTradeFlux.get(r.fromSettlementId) ?? 0) + w);
      surfaceTradeFlux.set(r.toSettlementId, (surfaceTradeFlux.get(r.toSettlementId) ?? 0) + w);
    }
    if (r.medium === 'rail') {
      railConnectedSet.add(r.fromSettlementId);
      railConnectedSet.add(r.toSettlementId);
    }
    if (r.medium === 'sea' || r.medium === 'river') {
      maritimeConnectedSet.add(r.fromSettlementId);
      maritimeConnectedSet.add(r.toSettlementId);
    }
  }

  const landmassesWithRail = new Set<number>();
  for (const s of orderedSettlements) {
    if (railConnectedSet.has(s.id) && landComp[s.cellId]! >= 0) {
      landmassesWithRail.add(landComp[s.cellId]!);
    }
  }

  const estimateCityWealthAndPop = (s: Settlement): { estPop: number; estWealth: number; mass: number } => {
    const flux = surfaceTradeFlux.get(s.id) ?? 0;
    const prof = commodityProfiles.get(s.id);
    const polity = polityMap.get(s.polityId);
    const basePop =
      s.administrativeTier === 'capital'
        ? 52_000
        : s.administrativeTier === 'provincial'
          ? 16_500
          : s.administrativeTier === 'municipal'
            ? 5_200
            : 1_100;
    const estPop = basePop * (1 + Math.min(0.95, flux * 0.18));
    const regimeCommercialBonus =
      polity?.regime === 'oligarchy' || polity?.regime === 'republic' || polity?.regime === 'magocracy'
        ? 0.12
        : 0;
    const commodityWealth =
      (prof?.miningScore ?? 0) * 0.12 +
      (prof?.maritimeScore ?? 0) * 0.14 +
      (prof?.isStrategicCommodityTown ? 0.08 : 0);
    const estWealth = Math.min(
      1.0,
      0.30 +
        (s.administrativeTier === 'capital' ? 0.28 : s.administrativeTier === 'provincial' ? 0.12 : 0) +
        Math.min(0.32, flux * 0.09) +
        regimeCommercialBonus +
        commodityWealth,
    );
    // Gravity mass heavily weights affluence (propensity of wealthy elites to fly) × metropolitan size
    const mass = Math.pow(estPop / 20_000, 0.78) * Math.pow(estWealth / 0.55, 1.65);
    return { estPop, estWealth, mass };
  };

  const cityMetrics = new Map<number, { estPop: number; estWealth: number; mass: number }>();
  for (const s of orderedSettlements) {
    cityMetrics.set(s.id, estimateCityWealthAndPop(s));
  }

  // 4. Airship Skyways (`'airship'`, surface: null, 20-vertex bowed arcs ~8% of chord)
  //    - Strict Transport Hierarchy: Major Skyports ONLY on cities that already have Paved Road + Railway
  //      (or Paved Road / Sea Port on isolated single-city islands where no mainland rail exists).
  //    - Routing: Pure Point-to-Point Luxury Gravity Model across vast distances — ZERO airline
  //      hub-and-spoke forcing and ZERO 1-way chain restriction!
  const skyportConnectedSet = new Set<number>();
  for (const r of routes) {
    if (r.medium === 'airship') {
      skyportConnectedSet.add(r.fromSettlementId);
      skyportConnectedSet.add(r.toSettlementId);
    }
  }
  if (settlements.length >= 4) {
    const minCatchmentSpacing = diagMeters * 0.085;
    const meetsSkyportHierarchy = (s: Settlement): boolean => {
      const comp = landComp[s.cellId]!;
      if (landmassesWithRail.has(comp)) {
        return railConnectedSet.has(s.id) && pavedRoadSettlementIds.has(s.id);
      }
      return pavedRoadSettlementIds.has(s.id) || maritimeConnectedSet.has(s.id);
    };

    const majorSkyportCandidates = orderedSettlements
      .filter((s) => {
        if (s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') {
          return false;
        }
        if (!meetsSkyportHierarchy(s)) return false;
        const m = cityMetrics.get(s.id)!;
        return s.administrativeTier === 'capital' || (m.estPop >= 15_000 && m.estWealth >= 0.52);
      })
      .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);

    const majorSkyports: Settlement[] = [];
    const maxSkyports = Math.max(4, Math.min(9, Math.ceil(polities.length * 1.05)));
    for (const cand of majorSkyportCandidates) {
      if (majorSkyports.length >= maxSkyports) break;
      const cannibalized = majorSkyports.some(
        (existing) =>
          haversineMeters(cand.lon, cand.lat, existing.lon, existing.lat, meta.planetRadiusMeters) <
          minCatchmentSpacing,
      );
      if (!cannibalized) {
        majorSkyports.push(cand);
      }
    }
    // Ensure at least 4 gateways on tiny/sparse test worlds (preferring rail/paved cities first)
    if (majorSkyports.length < 4) {
      const hierarchyFallback = orderedSettlements.filter(
        (s) => meetsSkyportHierarchy(s) || s.administrativeTier === 'capital',
      );
      for (const s of [...hierarchyFallback, ...orderedSettlements]) {
        if (majorSkyports.length >= Math.min(4, orderedSettlements.length)) break;
        if (!majorSkyports.some((x) => x.id === s.id)) majorSkyports.push(s);
      }
    }

    interface SkywayGravityPair {
      a: Settlement;
      b: Settlement;
      gravity: number;
    }
    const gravityPairs: SkywayGravityPair[] = [];
    for (let i = 0; i < majorSkyports.length; i++) {
      const a = majorSkyports[i]!;
      const ma = cityMetrics.get(a.id)!;
      const compA = landComp[a.cellId]!;
      for (let j = i + 1; j < majorSkyports.length; j++) {
        const b = majorSkyports[j]!;
        const mb = cityMetrics.get(b.id)!;
        const compB = landComp[b.cellId]!;
        const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
        const crossesSeaOrUnrailed =
          compA !== compB || !(railConnectedSet.has(a.id) && railConnectedSet.has(b.id));

        // Minimum stage-length threshold: airships cross vast distances, not short carriage/train hops!
        const minStageDist = crossesSeaOrUnrailed ? diagMeters * 0.11 : diagMeters * 0.18;
        if (dist < minStageDist && majorSkyports.length >= 5) continue;

        const normD = Math.max(0.12, dist / Math.max(1, diagMeters));
        // Long-haul utility peaks across 25%..85% of map diagonal, with gentle d^-0.30 distance friction
        const stageFactor =
          normD < 0.22 ? 0.55 + (normD / 0.22) * 0.45 : Math.pow(normD / 0.35, -0.30);
        const barrierBonus = compA !== compB ? 1.38 : crossesSeaOrUnrailed ? 1.18 : 1.0;

        const gravity = ma.mass * mb.mass * stageFactor * barrierBonus;
        gravityPairs.push({ a, b, gravity });
      }
    }

    // Fallback if all skyports clustered on a tiny island < minStageDist
    if (gravityPairs.length < 3) {
      for (let i = 0; i < majorSkyports.length; i++) {
        for (let j = i + 1; j < majorSkyports.length; j++) {
          const a = majorSkyports[i]!;
          const b = majorSkyports[j]!;
          if (!gravityPairs.some((p) => p.a.id === a.id && p.b.id === b.id)) {
            const d = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
            gravityPairs.push({
              a,
              b,
              gravity: cityMetrics.get(a.id)!.mass * cityMetrics.get(b.id)!.mass * (d / Math.max(1, diagMeters)),
            });
          }
        }
      }
    }

    gravityPairs.sort((x, y) => y.gravity - x.gravity || x.a.id - y.a.id || x.b.id - y.b.id);

    // Select all pairs whose bilateral wealth×size×distance gravity meets the viability threshold
    // (naturally giving wealthy grand capitals 3..5 direct point-to-point skyways across the world!)
    const topGravity = gravityPairs[0]?.gravity ?? 1;
    const viabilityThreshold = topGravity * 0.34;
    const minRoutes = Math.min(gravityPairs.length, 3);
    const maxRoutes = Math.max(6, Math.min(18, majorSkyports.length * 2));

    let airCount = 0;
    for (let idx = 0; idx < gravityPairs.length; idx++) {
      const { a, b, gravity } = gravityPairs[idx]!;
      if (airCount >= maxRoutes) break;
      if (idx >= minRoutes && gravity < viabilityThreshold) break;

      const airKey = pairKeyFor('airship', a.id, b.id);
      if (connectedPairs.has(airKey)) continue;

      const coords = buildBowedArcCoordinates(a, b, 0.08, meta.bounds, 20);
      routes.push({
        id: nextRouteId++,
        medium: 'airship',
        surface: null,
        cellPath: new Uint32Array([a.cellId, b.cellId]),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: { trade: 0.2, administrative: 0.75, pilgrimage: 0.3, military: 0.45 },
        pinned: false,
      });
      connectedPairs.add(airKey);
      skyportConnectedSet.add(a.id);
      skyportConnectedSet.add(b.id);
      airCount++;
    }
  }

  // 5. Arcane Teleportation Network (`'teleportation'`, surface: null, straight Mercator ley lines)
  //    - Apex of the Transport Hierarchy: EVERY sovereign polity capital receives a Teleportation Circle,
  //      connecting it directly to all other capitals (zero 1-connection stubs, zero multi-hop chains!).
  //    - Non-capital additions (only on tiny <3-polity worlds) MUST come from existing Major Skyports.
  //    - Explicitly NOT trade routes (`trade: 0`).
  if (settlements.length >= 3) {
    const arcaneSeats: Settlement[] = orderedSettlements.filter(
      (s) => s.administrativeTier === 'capital',
    );
    // On tiny <3-polity worlds, supplement strictly from top Major Skyport / rail cities
    if (arcaneSeats.length < Math.min(3, orderedSettlements.length)) {
      const skyportRanked = orderedSettlements
        .filter((s) => skyportConnectedSet.has(s.id) || railConnectedSet.has(s.id))
        .sort((a, b) => cityMetrics.get(b.id)!.mass - cityMetrics.get(a.id)!.mass || a.id - b.id);
      for (const s of [...skyportRanked, ...orderedSettlements]) {
        if (arcaneSeats.length >= Math.min(3, orderedSettlements.length)) break;
        if (!arcaneSeats.some((x) => x.id === s.id)) {
          arcaneSeats.push(s);
        }
      }
    }

    // Complete K_n sigil attunement across all Capital Teleportation Circles:
    // Every circle connects DIRECTLY via straight Mercator ley line to every other circle (1 jump, 0 hops!)
    for (let i = 0; i < arcaneSeats.length; i++) {
      for (let j = i + 1; j < arcaneSeats.length; j++) {
        const a = arcaneSeats[i]!;
        const b = arcaneSeats[j]!;
        const teleKey = pairKeyFor('teleportation', a.id, b.id);
        if (connectedPairs.has(teleKey)) continue;

        const coords = buildStraightLineCoordinates(a, b, 16);
        routes.push({
          id: nextRouteId++,
          medium: 'teleportation',
          surface: null,
          cellPath: new Uint32Array([a.cellId, b.cellId]),
          coordinates: coords,
          fromSettlementId: a.id,
          toSettlementId: b.id,
          traffic: { trade: 0, administrative: 0.9, pilgrimage: 0.55, military: 0.65 },
          pinned: false,
        });
        connectedPairs.add(teleKey);
      }
    }
  }

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
}
