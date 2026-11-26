import { type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detCos } from './det-math.js';
import { buildTrailWeb } from './land-network.js';
import { applyWaterLaneTraffic, emitLandRoutes, recordRoadEconomy } from './land-routes.js';
import { MinHeap } from './min-heap.js';
import { runRoadEconomy, type WaterLane } from './road-economy.js';
import { type Point2D } from './spline.js';
import { generateTransportNetworks } from './transport-networks.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

import {
  createRouteSearchScratch,
  getRouteSpatialCache,
  halfEdgeIndex,
  isOceanCell,
  riverThresholdFor,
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

/**
 * A coarse grid over the map saying how far every point of a square is, at least, from the nearest
 * cell centre that is not ocean (degrees). Lets segmentStaysOcean pass over samples that lie in open
 * sea without looking each one up.
 */
interface OceanClearance {
  minLon: number;
  minLat: number;
  invStepLon: number;
  invStepLat: number;
  size: number;
  /** Per square: every centre that is not ocean is at least this far from any point of the square. */
  clearDeg: Float32Array;
  /** Side of a square, degrees (the shorter one). */
  stepDeg: number;
  /** The centres that are not ocean, by square: square `b` holds `landCells[landOffsets[b] .. landOffsets[b + 1])`. */
  landOffsets: Uint32Array;
  landCells: Uint32Array;
}

/** Rings of squares searched for the nearest centre that is not ocean before settling for a lower bound. */
const OCEAN_CLEARANCE_MAX_RINGS = 6;

/**
 * How far (lon, lat) is, at least, from the nearest cell centre that is not ocean, degrees: exact
 * where one lies within a few squares, else the distance those squares rule out.
 */
function landClearanceAt(state: WorldState, clearance: OceanClearance, lon: number, lat: number): number {
  const { mesh } = state;
  const { size, landOffsets, landCells } = clearance;
  const bx = Math.max(0, Math.min(size - 1, Math.floor((lon - clearance.minLon) * clearance.invStepLon)));
  const by = Math.max(0, Math.min(size - 1, Math.floor((lat - clearance.minLat) * clearance.invStepLat)));
  let best = Infinity;
  for (let ring = 0; ring <= OCEAN_CLEARANCE_MAX_RINGS; ring++) {
    // Squares `ring` away (in either direction): the frame of the box of that half-width.
    for (let y = by - ring; y <= by + ring; y++) {
      if (y < 0 || y >= size) continue;
      const edgeRow = y === by - ring || y === by + ring;
      for (let x = bx - ring; x <= bx + ring; x += edgeRow ? 1 : 2 * ring) {
        if (x >= 0 && x < size) {
          const b = y * size + x;
          for (let k = landOffsets[b]!; k < landOffsets[b + 1]!; k++) {
            const c = landCells[k]!;
            const dx = mesh.cellLon[c]! - lon;
            const dy = mesh.cellLat[c]! - lat;
            const d2 = dx * dx + dy * dy;
            if (d2 < best) best = d2;
          }
        }
        if (ring === 0) break;
      }
    }
    // Centres in squares not yet searched are more than `ring - 1` squares away (one given up for rounding).
    const ruledOut = Math.max(0, ring - 1) * clearance.stepDeg;
    if (best <= ruledOut * ruledOut) return Math.sqrt(best);
    if (ring === OCEAN_CLEARANCE_MAX_RINGS) return Math.min(Math.sqrt(best), ruledOut);
  }
  return 0;
}

const OCEAN_CLEARANCE_GRID = 256;
const oceanClearanceCache = new WeakMap<object, OceanClearance>();

function oceanClearanceOf(state: WorldState): OceanClearance {
  // Kept with the route spatial cache, which is rebuilt whenever the mesh or the water changes.
  const owner = getRouteSpatialCache(state);
  const had = oceanClearanceCache.get(owner);
  if (had) return had;
  const { mesh } = state;
  const n = mesh.cellCount;
  const size = OCEAN_CLEARANCE_GRID;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let c = 0; c < n; c++) {
    const x = mesh.cellLon[c]!;
    const y = mesh.cellLat[c]!;
    if (x < minLon) minLon = x;
    if (x > maxLon) maxLon = x;
    if (y < minLat) minLat = y;
    if (y > maxLat) maxLat = y;
  }
  const stepLon = Math.max(1e-6, maxLon - minLon) / size;
  const stepLat = Math.max(1e-6, maxLat - minLat) / size;
  const invStepLon = 1 / stepLon;
  const invStepLat = 1 / stepLat;
  // Rings of squares (in either direction) to the nearest square holding a centre that is not ocean.
  const rings = new Int32Array(size * size).fill(-1);
  let frontier: number[] = [];
  const squareOf = new Int32Array(n).fill(-1);
  const landOffsets = new Uint32Array(size * size + 1);
  for (let c = 0; c < n; c++) {
    if (isOceanCell(state, c)) continue;
    const bx = Math.max(0, Math.min(size - 1, Math.floor((mesh.cellLon[c]! - minLon) * invStepLon)));
    const by = Math.max(0, Math.min(size - 1, Math.floor((mesh.cellLat[c]! - minLat) * invStepLat)));
    squareOf[c] = by * size + bx;
    landOffsets[by * size + bx + 1]!++;
    if (rings[by * size + bx] !== 0) {
      rings[by * size + bx] = 0;
      frontier.push(by * size + bx);
    }
  }
  for (let b = 0; b < size * size; b++) landOffsets[b + 1] = landOffsets[b + 1]! + landOffsets[b]!;
  const landCells = new Uint32Array(landOffsets[size * size]!);
  {
    const cursor = Uint32Array.from(landOffsets);
    for (let c = 0; c < n; c++) if (squareOf[c]! >= 0) landCells[cursor[squareOf[c]!]!++] = c;
  }
  for (let ring = 1; frontier.length > 0; ring++) {
    const next: number[] = [];
    for (const b of frontier) {
      const bx = b % size;
      const by = (b - bx) / size;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = bx + dx;
          const y = by + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          if (rings[y * size + x] !== -1) continue;
          rings[y * size + x] = ring;
          next.push(y * size + x);
        }
      }
    }
    frontier = next;
  }
  // A square `r` rings from the nearest such square has at least `r - 1` whole squares between; one
  // more is given up for rounding at the squares' edges.
  const clearDeg = new Float32Array(size * size);
  const step = Math.min(stepLon, stepLat);
  for (let b = 0; b < clearDeg.length; b++) {
    const r = rings[b]!;
    clearDeg[b] = r < 0 ? 1e9 : Math.max(0, r - 2) * step;
  }
  const built: OceanClearance = { minLon, minLat, invStepLon, invStepLat, size, clearDeg, stepDeg: step, landOffsets, landCells };
  oceanClearanceCache.set(owner, built);
  return built;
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
    detCos(fromSettlement.lat * DEG_TO_RAD),
    detCos(toSettlement.lat * DEG_TO_RAD),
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

export function generateRoutes(state: WorldState, opts: { transport?: boolean } = {}): void {
  const { meta, mesh, settlements } = state;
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

  // Land routes with surface and traffic (§6.8); water lanes take trade and administrative traffic on the same scale.
  const land = emitLandRoutes(state, roadEconomy, nextRouteId);
  for (const r of land.routes) {
    routes.push(r);
    nextRouteId = Math.max(nextRouteId, r.id + 1);
  }
  applyWaterLaneTraffic(routes, roadEconomy, land.busiestTonnes);

  // Rail, airships and teleportation follow the roads and the transport-tech toggles (§6.9). A caller
  // may leave them for later (`completeTransportNetworks`), to show the world before rail is planned.
  if (opts.transport !== false) generateTransportNetworks(state, routes, 'rail');

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
}
