import {
  BIOMES,
  createPrng,
  deriveSeed,
  haversineMeters,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
  type LandRouteSurface,
  type Polity,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';
import { MinHeap } from './min-heap.js';
import {
  computeSettlementCommodityProfiles,
  generateEngineeredRailRoutes,
} from './rail.js';
import { sampleCentripetalCatmullRomSpans, type Point2D } from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

function isDryLandCell(state: WorldState, c: number): boolean {
  return state.cells.elevationMeters[c]! >= 0 && state.cells.waterbodyId[c] === -1;
}

function isOceanCell(state: WorldState, c: number): boolean {
  return state.cells.waterbodyId[c] === 0 && state.cells.elevationMeters[c]! < 0;
}

function segmentStaysDryLand(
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

function buildSafeLandCoordinates(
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

const DEG_TO_RAD = Math.PI / 180;

interface RouteSearchScratch {
  gScore: Float64Array;
  rawMeters: Float64Array;
  cameFrom: Int32Array;
  closed: Uint8Array;
  stamp: Uint32Array;
  gen: number;
}

function createRouteSearchScratch(cellCount: number): RouteSearchScratch {
  return {
    gScore: new Float64Array(cellCount),
    rawMeters: new Float64Array(cellCount),
    cameFrom: new Int32Array(cellCount),
    closed: new Uint8Array(cellCount),
    stamp: new Uint32Array(cellCount),
    gen: 0,
  };
}

interface RouteSpatialCache {
  stamp: string;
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

function getRouteSpatialCache(state: WorldState): RouteSpatialCache {
  const { meta, mesh, cells } = state;
  const n = mesh.cellCount;
  const last = Math.max(0, n - 1);
  const stamp = `${n}:${mesh.cellLon[0] ?? 0}:${mesh.cellLat[0] ?? 0}:${mesh.cellLon[last] ?? 0}:${mesh.cellLat[last] ?? 0}:${cells.waterbodyId[0] ?? -2}:${cells.waterbodyId[last] ?? -2}`;
  const cached = routeSpatialCache.get(state);
  if (cached && cached.stamp === stamp) {
    return cached;
  }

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
  return built;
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

function roadEdgeKey(u: number, v: number): string {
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

interface SettlementEdge {
  a: Settlement;
  b: Settlement;
  dist: number;
}

interface SettlementProximityGraph {
  urquhart: SettlementEdge[];
  delaunay: SettlementEdge[];
  neighborsById: Map<number, Settlement[]>;
}

/**
 * Builds the 2D cosine-corrected Delaunay triangulation and its Urquhart subgraph
 * (longest edge removed from each triangle) plus 1-ring Delaunay neighbor lists.
 */
function computeDelaunayAndUrquhartEdges(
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
  const cosLat = Math.max(0.15, Math.cos((latSum / count) * DEG_TO_RAD));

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

class PlanarRoadGraphState {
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

  wouldCrossExisting(u: number, v: number): boolean {
    if (this.edges.has(roadEdgeKey(u, v))) return false;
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

function computeDryStepWaypoints(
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

function hasDryCellCrossing(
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

function findLandPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  roadGraph: PlanarRoadGraphState,
  settlementCells: ReadonlySet<number>,
  settlementByCell: ReadonlyMap<number, Settlement>,
  riverThreshold: number,
  preferredPolityId: number = 0,
  maxCost: number = Infinity,
  scratch?: RouteSearchScratch,
  maxRawMeters: number = Infinity,
  sharedEdgeCostFactor: number = 0.08,
  coastalPenaltyFactor: number = 1.0,
  isArterialSearch: boolean = false,
): { path: number[]; cost: number; rawMeters: number } | null {
  const { meta, mesh, cells } = state;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const spatial = getRouteSpatialCache(state);
  const n = mesh.cellCount;
  const activeScratch = scratch ?? createRouteSearchScratch(n);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters: scratchRawMeters, cameFrom, closed, stamp } = activeScratch;

  stamp[startCell] = gen;
  gScore[startCell] = 0;
  scratchRawMeters[startCell] = 0;
  cameFrom[startCell] = -1;
  closed[startCell] = 0;

  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;
  const minMult = Math.min(0.49, sharedEdgeCostFactor) * 0.92;
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * minMult;

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;
    const curG = gScore[cur]!;
    if (curG > maxCost) continue;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      const collapsedPath = roadGraph.collapseShortBypassChords(path, settlementCells);
      let rawMeters = 0;
      for (let k = 0; k < collapsedPath.length - 1; k++) {
        const c0 = collapsedPath[k]!;
        const c1 = collapsedPath[k + 1]!;
        rawMeters += haversineMeters(
          mesh.cellLon[c0]!,
          mesh.cellLat[c0]!,
          mesh.cellLon[c1]!,
          mesh.cellLat[c1]!,
          meta.planetRadiusMeters,
        );
      }
      return {
        path: collapsedPath,
        cost: curG,
        rawMeters,
      };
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
        dc = hasDryCellCrossing(state, cur, nb, settlementByCell) ? 1 : -1;
        roadGraph.dryHalfEdge[i] = dc;
      }
      if (dc < 0) continue;
      if (roadGraph.wouldCrossExisting(cur, nb)) continue;

      const dist = spatial.halfEdgeDistMeters[i]!;
      const tentativeRaw = curRaw + dist;
      const nbLat = mesh.cellLat[nb]!;
      const nbLon = mesh.cellLon[nb]!;
      if (maxRawMeters < Infinity) {
        const remStraight =
          haversineMeters(nbLon, nbLat, goalLon, goalLat, meta.planetRadiusMeters) * 0.985;
        if (tentativeRaw + remStraight > maxRawMeters) continue;
      }

      const effectiveRun = Math.max(120, Math.min(dist, 38_000));
      const slope = Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[cur]!) / effectiveRun;
      const eKey = roadEdgeKey(cur, nb);
      const isShared = roadGraph.edges.has(eKey);
      const bothCoastalStep =
        coastalPenaltyFactor > 1.0 &&
        nb !== goalCell &&
        cur !== startCell &&
        spatial.isCoastalLand[cur] === 1 &&
        spatial.isCoastalLand[nb] === 1;

      let stepCost: number;
      if (isShared) {
        // Paved/maintained highway already exists — travelers reuse it at marginal cost.
        const sharedCoastMult = bothCoastalStep ? Math.max(1.0, coastalPenaltyFactor * 0.85) : 1.0;
        stepCost = dist * (1 + slope * 12) * sharedEdgeCostFactor * sharedCoastMult;
      } else {
        const effElev = spatial.halfEdgeEffElev[i]!;
        const nbBiome = BIOMES[cells.biomeId[nb]!]!;
        const biomePenalty = nbBiome === 'ice' ? 40.0 : nbBiome === 'alpine' ? 5.0 : 1.0;
        const elevPenalty = isArterialSearch
          ? effElev <= 220
            ? 1.0
            : effElev <= 420
              ? 1.0 + Math.pow((effElev - 220) / 200, 1.5) * 2.5
              : effElev <= 780
                ? 3.5 + Math.pow((effElev - 420) / 200, 1.85) * 7.5
                : 26.0 + Math.pow((effElev - 780) / 200, 2.1) * 14.0
          : effElev <= 250
            ? 1.0
            : effElev <= 480
              ? 1.0 + Math.pow((effElev - 250) / 230, 1.55) * 1.4
              : effElev <= 900
                ? 2.4 + Math.pow((effElev - 480) / 240, 1.8) * 3.8
                : 13.0 + Math.pow((effElev - 900) / 240, 2.0) * 8.0;
        const pClass = nb === goalCell ? 0 : spatial.peakClass[nb]!;
        const summitPenalty =
          pClass === 4
            ? isArterialSearch
              ? 18.0
              : 8.5
            : pClass === 3
              ? isArterialSearch
                ? 8.0
                : 3.4
              : pClass === 1
                ? 0.86
                : 1.0;
        const slopePenalty = slope <= 0.008 ? 1 + slope * 40 : 1.32 + (slope - 0.008) * 175;
        const riverPenalty = cells.runoffFlux[nb]! > riverThreshold ? 2.6 : 1.0;
        const borderPenalty =
          preferredPolityId > 0
            ? cells.polityId[nb] !== preferredPolityId
              ? 3.4
              : 1.0
            : cells.polityId[nb] !== cells.polityId[cur]
              ? 1.15
              : 1.0;
        const cornerWebPenalty =
          roadGraph.nodes.has(cur) &&
          roadGraph.nodes.has(nb) &&
          roadGraph.hasShortExistingHopPath(cur, nb, 3)
            ? 2.4
            : 1.0;
        const coastalPenalty = bothCoastalStep ? coastalPenaltyFactor : 1.0;
        const settlementSnap =
          (settlementCells.has(nb) && nb !== goalCell) ||
          (settlementCells.has(cur) && cur !== startCell)
            ? 0.58
            : 1.0;
        stepCost =
          dist *
          biomePenalty *
          elevPenalty *
          summitPenalty *
          slopePenalty *
          riverPenalty *
          borderPenalty *
          cornerWebPenalty *
          coastalPenalty *
          settlementSnap;
      }

      const tentativeG = curG + stepCost;
      if (tentativeG > maxCost) continue;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        scratchRawMeters[nb] = tentativeRaw;
        const cosUpper = Math.cos(
          Math.min(89.9, Math.max(Math.abs(nbLat), Math.abs(goalLat))) * DEG_TO_RAD,
        );
        const h = Math.hypot((nbLon - goalLon) * cosUpper, nbLat - goalLat) * heuristicFactor;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

function smoothSingleRoadChainCoords(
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
  const { meta, mesh, cells, settlements, polities } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  let nextRouteId = routes.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const riverThreshold =
    Math.min(26, Math.max(11.5, 13.5 * Math.pow(mesh.cellCount / 4000, -0.10))) * 1.5;

  const settlementByCell = new Map<number, Settlement>();
  for (const s of settlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const settlementCells = new Set<number>(settlementByCell.keys());
  const roadNodeNx = new Float64Array(mesh.cellCount);
  const roadNodeNy = new Float64Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    roadNodeNx[c] = nx;
    roadNodeNy[c] = ny;
  }

  const routeScratch = createRouteSearchScratch(mesh.cellCount);
  const roadGraph = new PlanarRoadGraphState(state, roadNodeNx, roadNodeNy);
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
      roadGraph.addPath(Array.from(r.cellPath));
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

  // 1. Shared Planar "King's Road" (`Via Regia`) Land Network:
  //    - Tier 1A: Royal/Imperial Paved Trunk MST + inter-capital highways across each landmass
  //    - Tier 1B: Unpaved regional branches & genuine cross-country / mountain-pass shortcuts
  //    - Single-pass ElementaryChain fairing so shared roads have 100% identical geometry (zero clovers!)
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );

  const landComp = new Int32Array(mesh.cellCount).fill(-1);
  let nextCompId = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (landComp[c] !== -1 || !isDryLandCell(state, c)) continue;
    const cid = nextCompId++;
    landComp[c] = cid;
    const q = [c];
    for (let qi = 0; qi < q.length; qi++) {
      const cur = q[qi]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (landComp[nb] === -1 && isDryLandCell(state, nb) && getSharedVoronoiEdge(mesh, cur, nb)) {
          landComp[nb] = cid;
          q.push(nb);
        }
      }
    }
  }

  const settlementsByComp = new Map<number, Settlement[]>();
  for (const s of orderedSettlements) {
    const comp = landComp[s.cellId]!;
    if (comp < 0) continue;
    const list = settlementsByComp.get(comp) ?? [];
    list.push(s);
    settlementsByComp.set(comp, list);
  }

  type CorridorTier = 'arterial' | 'secondary' | 'local';
  const rawLandCorridors: Array<{ cells: number[]; tier: CorridorTier }> = [];
  const arterialEdges = new Set<string>();
  const secondaryRoadEdges = new Set<string>();
  const arterialNodes = new Set<number>();
  const islandArterialRootCells = new Set<number>();
  const roadEdgeUseCount = new Map<string, number>();

  const registerLandCorridor = (cellPath: number[], tier: CorridorTier): void => {
    roadGraph.addPath(cellPath);
    rawLandCorridors.push({ cells: cellPath, tier });
    for (let i = 0; i < cellPath.length; i++) {
      if (tier === 'arterial') arterialNodes.add(cellPath[i]!);
      if (i < cellPath.length - 1) {
        const ek = roadEdgeKey(cellPath[i]!, cellPath[i + 1]!);
        roadEdgeUseCount.set(ek, (roadEdgeUseCount.get(ek) ?? 0) + 1);
        if (tier === 'arterial') arterialEdges.add(ek);
        else if (tier === 'secondary') secondaryRoadEdges.add(ek);
      }
    }
  };

  const landDiagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );

  const shortestGraphRoadMeters = (
    startC: number,
    goalC: number,
    maxMeters: number = Infinity,
  ): number => {
    if (startC === goalC) return 0;
    if (!roadGraph.nodes.has(startC) || !roadGraph.nodes.has(goalC)) return Infinity;
    const gen = ++routeScratch.gen;
    const { gScore, closed, stamp } = routeScratch;
    stamp[startC] = gen;
    gScore[startC] = 0;
    closed[startC] = 0;
    const pq = new MinHeap();
    pq.push(startC, 0);
    while (pq.size > 0) {
      const top = pq.pop()!;
      const cur = top.id;
      if (top.key > maxMeters) return Infinity;
      if (cur === goalC) return top.key;
      if (stamp[cur] === gen && closed[cur]) continue;
      stamp[cur] = gen;
      closed[cur] = 1;
      const nbs = roadGraph.nodeNeighborDists.get(cur);
      if (!nbs) continue;
      for (let i = 0; i < nbs.length; i++) {
        const { to: nb, dist } = nbs[i]!;
        if (stamp[nb] === gen && closed[nb]) continue;
        const d = top.key + dist;
        if (d <= maxMeters && (stamp[nb] !== gen || d < gScore[nb]!)) {
          stamp[nb] = gen;
          closed[nb] = 0;
          gScore[nb] = d;
          pq.push(nb, d);
        }
      }
    }
    return Infinity;
  };

  const shortestDomesticGraphRoadMeters = (
    startC: number,
    goalC: number,
    polityId: number,
    maxMeters: number = Infinity,
  ): number => {
    if (startC === goalC) return 0;
    if (!roadGraph.nodes.has(startC) || !roadGraph.nodes.has(goalC)) return Infinity;
    const gen = ++routeScratch.gen;
    const { gScore, closed, stamp } = routeScratch;
    stamp[startC] = gen;
    gScore[startC] = 0;
    closed[startC] = 0;
    const pq = new MinHeap();
    pq.push(startC, 0);
    while (pq.size > 0) {
      const top = pq.pop()!;
      const cur = top.id;
      if (top.key > maxMeters) return Infinity;
      if (cur === goalC) return top.key;
      if (stamp[cur] === gen && closed[cur]) continue;
      stamp[cur] = gen;
      closed[cur] = 1;
      const nbs = roadGraph.nodeNeighborDists.get(cur);
      if (!nbs) continue;
      for (let i = 0; i < nbs.length; i++) {
        const { to: nb, dist } = nbs[i]!;
        if (stamp[nb] === gen && closed[nb]) continue;
        const inPolity =
          cells.polityId[nb] === polityId || settlementByCell.get(nb)?.polityId === polityId;
        if (!inPolity) continue;
        const d = top.key + dist;
        if (d <= maxMeters && (stamp[nb] !== gen || d < gScore[nb]!)) {
          stamp[nb] = gen;
          closed[nb] = 0;
          gScore[nb] = d;
          pq.push(nb, d);
        }
      }
    }
    return Infinity;
  };

  const shortestEdgeSetMeters = (
    startC: number,
    goalC: number,
    allowedEdges: ReadonlySet<string>,
    maxMeters: number = Infinity,
  ): number => {
    if (startC === goalC) return 0;
    if (!roadGraph.nodes.has(startC) || !roadGraph.nodes.has(goalC)) return Infinity;
    const gen = ++routeScratch.gen;
    const { gScore, closed, stamp } = routeScratch;
    stamp[startC] = gen;
    gScore[startC] = 0;
    closed[startC] = 0;
    const pq = new MinHeap();
    pq.push(startC, 0);
    while (pq.size > 0) {
      const top = pq.pop()!;
      const cur = top.id;
      if (top.key > maxMeters) return Infinity;
      if (cur === goalC) return top.key;
      if (stamp[cur] === gen && closed[cur]) continue;
      stamp[cur] = gen;
      closed[cur] = 1;
      const nbs = roadGraph.nodeNeighborDists.get(cur);
      if (!nbs) continue;
      for (let i = 0; i < nbs.length; i++) {
        const { to: nb, dist } = nbs[i]!;
        if (stamp[nb] === gen && closed[nb]) continue;
        if (!allowedEdges.has(roadEdgeKey(cur, nb))) continue;
        const d = top.key + dist;
        if (d <= maxMeters && (stamp[nb] !== gen || d < gScore[nb]!)) {
          stamp[nb] = gen;
          closed[nb] = 0;
          gScore[nb] = d;
          pq.push(nb, d);
        }
      }
    }
    return Infinity;
  };

  const routeSpatial = getRouteSpatialCache(state);

  const inspectPathTerrain = (
    path: ReadonlyArray<number>,
  ): {
    maxElev: number;
    maxRawCellElev: number;
    excessClimb: number;
    summitHits: number;
    ridgeHits: number;
  } => {
    const baseElev = Math.max(
      0,
      cells.elevationMeters[path[0]!]!,
      cells.elevationMeters[path[path.length - 1]!]!,
    );
    let maxElev = baseElev;
    let maxRawCellElev = baseElev;
    let summitHits = 0;
    let ridgeHits = 0;

    for (let k = 0; k < path.length - 1; k++) {
      const u = path[k]!;
      const v = path[k + 1]!;
      const s = mesh.cellNeighborOffsets[u]!;
      const e = mesh.cellNeighborOffsets[u + 1]!;
      for (let i = s; i < e; i++) {
        if (mesh.cellNeighborIds[i] === v) {
          const effE = routeSpatial.halfEdgeEffElev[i]!;
          if (effE > maxElev) maxElev = effE;
          break;
        }
      }
    }

    for (let idx = 1; idx < path.length - 1; idx++) {
      const c = path[idx]!;
      const el = cells.elevationMeters[c]!;
      const visEl = routeSpatial.cellVisualElev[c]!;
      if (el > maxRawCellElev) maxRawCellElev = el;
      if (el > maxElev) maxElev = el;
      if (visEl > maxElev) maxElev = visEl;
      if (!settlementCells.has(c)) {
        const pc = routeSpatial.peakClass[c]!;
        if (pc === 4 || (pc === 3 && el >= 780)) {
          summitHits++;
        }
        if (pc >= 3 || el > 430) {
          ridgeHits++;
        }
      }
    }

    return {
      maxElev,
      maxRawCellElev,
      excessClimb: Math.max(0, maxElev - baseElev),
      summitHits,
      ridgeHits,
    };
  };

  const routeLandWithStretch = (
    fromCell: number,
    toCell: number,
    dist: number,
    preferredPolityId: number,
    maxCostMult: number,
    maxRawStretch: number,
    fallbackRatio?: number,
    maxExcessClimbMeters: number = 360,
    allowSummitCross: boolean = false,
    coastalPenaltyFactor: number = 1.0,
    maxAbsElevMeters: number = Infinity,
    isArterialSearch: boolean = false,
  ): { path: number[]; cost: number; rawMeters: number } | null => {
    let found = findLandPath(
      state,
      fromCell,
      toCell,
      roadGraph,
      settlementCells,
      settlementByCell,
      riverThreshold,
      preferredPolityId,
      dist * maxCostMult,
      routeScratch,
      dist * maxRawStretch,
      0.65,
      coastalPenaltyFactor,
      isArterialSearch,
    );
    if (
      preferredPolityId > 0 &&
      (!found || (fallbackRatio !== undefined && found.rawMeters > dist * fallbackRatio))
    ) {
      const alt = findLandPath(
        state,
        fromCell,
        toCell,
        roadGraph,
        settlementCells,
        settlementByCell,
        riverThreshold,
        0,
        dist * Math.min(maxCostMult, 6.0),
        routeScratch,
        dist * maxRawStretch,
        0.65,
        coastalPenaltyFactor,
        isArterialSearch,
      );
      if (alt && (!found || alt.rawMeters < found.rawMeters)) {
        found = alt;
      }
    }
    if (!found || found.path.length < 2 || found.rawMeters > dist * maxRawStretch) {
      return null;
    }
    const terr = inspectPathTerrain(found.path);
    if (
      terr.maxElev > maxAbsElevMeters ||
      terr.excessClimb > maxExcessClimbMeters ||
      (!allowSummitCross && terr.summitHits > 0)
    ) {
      return null;
    }
    return found;
  };

  const attachIsolatedSettlement = (
    a: Settlement,
    candidates: readonly Settlement[],
    tier: CorridorTier,
  ): void => {
    if (roadGraph.nodes.has(a.cellId)) return;
    const onRoadCands: Array<{ b: Settlement; dist: number }> = [];
    const anyCands: Array<{ b: Settlement; dist: number }> = [];
    for (const b of candidates) {
      if (b.id === a.id || b.cellId === a.cellId) continue;
      const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
      anyCands.push({ b, dist });
      if (roadGraph.nodes.has(b.cellId)) {
        onRoadCands.push({ b, dist });
      }
    }
    onRoadCands.sort((x, y) => x.dist - y.dist || x.b.id - y.b.id);
    anyCands.sort((x, y) => x.dist - y.dist || x.b.id - y.b.id);

    const targets: Array<{ b: Settlement; dist: number }> = [];
    if (onRoadCands.length > 0) {
      targets.push(...onRoadCands.slice(0, 4));
      if (a.polityId > 0) {
        const closestDom = onRoadCands.find((entry) => entry.b.polityId === a.polityId);
        if (closestDom && !targets.some((t) => t.b.id === closestDom.b.id)) {
          targets.push(closestDom);
        }
      }
    } else {
      targets.push(...anyCands.slice(0, 3));
    }
    if (targets.length === 0) return;

    let bestPath: number[] | null = null;
    let bestCost = Infinity;
    for (const { b } of targets) {
      const samePol = a.polityId > 0 && a.polityId === b.polityId;
      let found = findLandPath(
        state,
        a.cellId,
        b.cellId,
        roadGraph,
        settlementCells,
        settlementByCell,
        riverThreshold,
        samePol ? a.polityId : 0,
        bestCost,
        routeScratch,
      );
      if (!found && samePol) {
        found = findLandPath(
          state,
          a.cellId,
          b.cellId,
          roadGraph,
          settlementCells,
          settlementByCell,
          riverThreshold,
          0,
          bestCost,
          routeScratch,
        );
      }
      if (found && found.path.length >= 2 && found.cost < bestCost) {
        bestCost = found.cost;
        bestPath = found.path;
      }
    }
    if (bestPath) {
      registerLandCorridor(bestPath, tier);
    }
  };

  const commodityProfiles = computeSettlementCommodityProfiles(state);
  const scoreUrbanImportance = (s: Settlement): number => {
    const prof = commodityProfiles.get(s.id);
    const tierBase =
      s.administrativeTier === 'provincial'
        ? 3.2
        : s.administrativeTier === 'municipal'
          ? 1.45
          : 0.25;
    const riverScore = Math.min(0.65, cells.runoffFlux[s.cellId]! / 26);
    const commodityScore =
      (prof?.miningScore ?? 0) * 0.45 +
      (prof?.timberScore ?? 0) * 0.2 +
      (prof?.isStrategicCommodityTown ? 0.55 : 0);
    const elevScore = Math.max(0, 1 - cells.elevationMeters[s.cellId]! / 1200) * 0.35;
    return tierBase + riverScore + commodityScore + elevScore;
  };

  const pavedRoadSettlementIds = new Set<number>();
  const pavedRoadEdges = new Set<string>();
  for (const r of routes) {
    if (r.medium === 'land' && r.surface === 'paved-road') {
      pavedRoadSettlementIds.add(r.fromSettlementId);
      pavedRoadSettlementIds.add(r.toSettlementId);
      for (let i = 0; i < r.cellPath.length - 1; i++) {
        pavedRoadEdges.add(roadEdgeKey(r.cellPath[i]!, r.cellPath[i + 1]!));
      }
    }
  }

  for (const [compId, compSetts] of settlementsByComp.entries()) {
    if (compSetts.length < 2) continue;
    const compCapitals = compSetts.filter((s) => s.administrativeTier === 'capital');

    // Phase 1A: Domestic Kingdom Interior Paved Network (`'arterial'` -> `'paved-road'`)
    const settlementsByPolity = new Map<number, Settlement[]>();
    for (const s of compSetts) {
      if (s.polityId <= 0) continue;
      const list = settlementsByPolity.get(s.polityId) ?? [];
      list.push(s);
      settlementsByPolity.set(s.polityId, list);
    }

    const ARTERIAL_COAST_PENALTY = 1.18;
    const isLowlandArterialEligible = (s: Settlement): boolean =>
      s.administrativeTier !== 'none' &&
      cells.elevationMeters[s.cellId]! <= 360 &&
      routeSpatial.cellVisualElev[s.cellId]! <= 430;

    const polityArterialHubs = new Map<number, Settlement[]>();
    for (const [pid, pSetts] of settlementsByPolity.entries()) {
      const cap = pSetts.find((s) => s.administrativeTier === 'capital');
      const pProvincials = pSetts.filter((s) => s.administrativeTier === 'provincial');
      let anchor: Settlement | null = null;
      if (cap) {
        anchor = cap;
      } else if (compCapitals.length === 0 && pProvincials.length >= 2) {
        anchor = pProvincials[0]!;
        islandArterialRootCells.add(anchor.cellId);
      }
      if (!anchor) continue;

      let minLon = Infinity;
      let maxLon = -Infinity;
      let minLat = Infinity;
      let maxLat = -Infinity;
      let sumLon = 0;
      let sumLat = 0;
      for (const s of pSetts) {
        if (s.lon < minLon) minLon = s.lon;
        if (s.lon > maxLon) maxLon = s.lon;
        if (s.lat < minLat) minLat = s.lat;
        if (s.lat > maxLat) maxLat = s.lat;
        sumLon += s.lon;
        sumLat += s.lat;
      }
      const centLon = sumLon / Math.max(1, pSetts.length);
      const centLat = sumLat / Math.max(1, pSetts.length);
      const politySpanMeters = haversineMeters(
        minLon,
        minLat,
        maxLon,
        maxLat,
        meta.planetRadiusMeters,
      );
      const centralityScore = (s: Settlement): number => {
        if (politySpanMeters < 1000) return 0;
        const dCent = haversineMeters(s.lon, s.lat, centLon, centLat, meta.planetRadiusMeters);
        return Math.max(0, 1 - dCent / (politySpanMeters * 0.45)) * 0.4;
      };

      const nonAnchor = pSetts.filter((s) => s.id !== anchor!.id);
      const lowlandEligible = nonAnchor.filter((s) => isLowlandArterialEligible(s));
      const fallbackPool = nonAnchor
        .filter((s) => s.administrativeTier !== 'none')
        .sort(
          (x, y) =>
            cells.elevationMeters[x.cellId]! - cells.elevationMeters[y.cellId]! || x.id - y.id,
        );
      const eligiblePool = lowlandEligible.length >= 2 ? lowlandEligible : fallbackPool;

      const inlandPool = eligiblePool
        .filter((s) => routeSpatial.isCoastalLand[s.cellId] === 0)
        .sort(
          (x, y) =>
            scoreUrbanImportance(y) +
            centralityScore(y) -
            (scoreUrbanImportance(x) + centralityScore(x)) || x.id - y.id,
        );
      const coastalPool = eligiblePool
        .filter((s) => routeSpatial.isCoastalLand[s.cellId] === 1)
        .sort((x, y) => scoreUrbanImportance(y) - scoreUrbanImportance(x) || x.id - y.id);

      const domesticHubs: Settlement[] = [];
      const chosenIds = new Set<number>([anchor.id]);
      const targetInlandHubs = Math.min(
        inlandPool.length,
        Math.max(2, Math.min(7, Math.round(pSetts.length * 0.1))),
      );

      for (const s of inlandPool) {
        if (s.administrativeTier !== 'provincial') continue;
        chosenIds.add(s.id);
        domesticHubs.push(s);
      }

      const hubMinSep = Math.max(landDiagMeters * 0.028, politySpanMeters * 0.18);
      for (const minTier of [1, 0]) {
        for (const sep of [hubMinSep, hubMinSep * 0.55, 0]) {
          for (const s of inlandPool) {
            if (domesticHubs.length >= targetInlandHubs) break;
            if (chosenIds.has(s.id) || tierRank(s.administrativeTier) < minTier) continue;
            if (sep > 0) {
              const allPicked = [anchor, ...domesticHubs];
              const tooClose = allPicked.some(
                (m) => haversineMeters(s.lon, s.lat, m.lon, m.lat, meta.planetRadiusMeters) < sep,
              );
              if (tooClose) continue;
            }
            chosenIds.add(s.id);
            domesticHubs.push(s);
          }
        }
      }

      if (routeSpatial.isCoastalLand[anchor.cellId] === 0) {
        const topPort = coastalPool.find((s) => !chosenIds.has(s.id));
        if (topPort) {
          chosenIds.add(topPort.id);
          domesticHubs.push(topPort);
        }
      }

      const existingStrategicCount = domesticHubs.filter(
        (s) => commodityProfiles.get(s.id)?.isStrategicCommodityTown === true,
      ).length;
      if (existingStrategicCount < 2) {
        const strategicExtras = eligiblePool
          .filter(
            (s) =>
              !chosenIds.has(s.id) &&
              commodityProfiles.get(s.id)?.isStrategicCommodityTown === true,
          )
          .sort((x, y) => {
            const cx = routeSpatial.isCoastalLand[x.cellId]!;
            const cy = routeSpatial.isCoastalLand[y.cellId]!;
            if (cx !== cy) return cx - cy; // prefer inland strategic producers first
            return scoreUrbanImportance(y) - scoreUrbanImportance(x) || x.id - y.id;
          })
          .slice(0, 2 - existingStrategicCount);
        for (const st of strategicExtras) {
          chosenIds.add(st.id);
          domesticHubs.push(st);
        }
      }

      if (domesticHubs.length === 0 && pSetts.length >= 2) {
        const nearest = pSetts
          .filter((s) => s.id !== anchor!.id)
          .map((s) => ({
            s,
            d: haversineMeters(anchor!.lon, anchor!.lat, s.lon, s.lat, meta.planetRadiusMeters),
          }))
          .sort((x, y) => x.d - y.d)[0];
        if (nearest) domesticHubs.push(nearest.s);
      }

      const polityPavedElevCap = Math.max(450, routeSpatial.cellVisualElev[anchor.cellId]! + 160);

      // Connect [anchor, ...domesticHubs] via Capital-Rooted Lowland/Valley Arterial Tree
      const linkedHubs: Settlement[] = [anchor];
      const unlinked = new Set<Settlement>(domesticHubs);
      let hubGuard = 0;
      while (unlinked.size > 0 && hubGuard++ < domesticHubs.length + 4) {
        let bestPair: { src: Settlement; dst: Settlement; dist: number; weight: number } | null =
          null;
        for (const dst of unlinked) {
          for (const src of linkedHubs) {
            if (src.cellId === dst.cellId) continue;
            const dist = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
            const bothCoast =
              routeSpatial.isCoastalLand[src.cellId] === 1 &&
              routeSpatial.isCoastalLand[dst.cellId] === 1;
            const weight = dist * (src.id === anchor.id ? 0.86 : 1.0) * (bothCoast ? 1.65 : 1.0);
            if (!bestPair || weight < bestPair.weight) {
              bestPair = { src, dst, dist, weight };
            }
          }
        }
        if (!bestPair) break;
        const { src, dst, dist } = bestPair;
        unlinked.delete(dst);
        if (shortestEdgeSetMeters(src.cellId, dst.cellId, arterialEdges, dist * 1.8) <= dist * 1.8) {
          linkedHubs.push(dst);
          continue;
        }
        const firstSpoke = linkedHubs.length === 1 && !arterialNodes.has(anchor.cellId);
        const spokeMaxRaw = firstSpoke ? Infinity : dist * 3.4;
        const spokeSharedFactor = firstSpoke ? 0.08 : 0.25;
        let found = findLandPath(
          state,
          src.cellId,
          dst.cellId,
          roadGraph,
          settlementCells,
          settlementByCell,
          riverThreshold,
          pid,
          dist * 7.5,
          routeScratch,
          spokeMaxRaw,
          spokeSharedFactor,
          ARTERIAL_COAST_PENALTY,
          true,
        );
        if (!found || found.rawMeters > dist * 3.45) {
          const alt = findLandPath(
            state,
            src.cellId,
            dst.cellId,
            roadGraph,
            settlementCells,
            settlementByCell,
            riverThreshold,
            0,
            dist * 6.5,
            routeScratch,
            spokeMaxRaw,
            spokeSharedFactor,
            ARTERIAL_COAST_PENALTY,
            true,
          );
          if (alt && (!found || alt.rawMeters < found.rawMeters)) {
            found = alt;
          }
        }
        if (found && found.path.length >= 2) {
          const terr = inspectPathTerrain(found.path);
          if (terr.maxElev <= polityPavedElevCap && terr.summitHits === 0) {
            registerLandCorridor(found.path, 'arterial');
            linkedHubs.push(dst);
            for (const cid of found.path) {
              const onPath = settlementByCell.get(cid);
              if (onPath && unlinked.has(onPath)) {
                unlinked.delete(onPath);
                linkedHubs.push(onPath);
              }
            }
          } else {
            registerLandCorridor(found.path, 'secondary');
          }
        }
      }

      // Add Domestic Interior Arterial Chords among linkedHubs (skipping coast-to-coast rings)
      if (linkedHubs.length >= 2) {
        const { urquhart: domUrq } = computeDelaunayAndUrquhartEdges(
          linkedHubs,
          meta.planetRadiusMeters,
        );
        for (const { a, b, dist } of domUrq) {
          if (a.cellId === b.cellId) continue;
          if (
            routeSpatial.isCoastalLand[a.cellId] === 1 &&
            routeSpatial.isCoastalLand[b.cellId] === 1
          ) {
            continue;
          }
          if (shortestEdgeSetMeters(a.cellId, b.cellId, arterialEdges, dist * 1.8) <= dist * 1.8) {
            continue;
          }
          const found = routeLandWithStretch(
            a.cellId,
            b.cellId,
            dist,
            pid,
            4.8,
            2.6,
            2.6,
            260,
            false,
            ARTERIAL_COAST_PENALTY,
            polityPavedElevCap,
            true,
          );
          if (found) {
            registerLandCorridor(found.path, 'arterial');
          }
        }
      }

      polityArterialHubs.set(pid, linkedHubs);
    }

    // Handle isolated Free City-State capital sharing a landmass with another polity when it had <2 same-polity towns
    if (compCapitals.length === 1 && !arterialNodes.has(compCapitals[0]!.cellId)) {
      const cap = compCapitals[0]!;
      const cand = compSetts
        .filter((s) => s.id !== cap.id)
        .sort(
          (x, y) =>
            tierRank(y.administrativeTier) - tierRank(x.administrativeTier) ||
            haversineMeters(cap.lon, cap.lat, x.lon, x.lat, meta.planetRadiusMeters) -
              haversineMeters(cap.lon, cap.lat, y.lon, y.lat, meta.planetRadiusMeters),
        )[0];
      if (cand) {
        const found = findLandPath(
          state,
          cap.cellId,
          cand.cellId,
          roadGraph,
          settlementCells,
          settlementByCell,
          riverThreshold,
          0,
          Infinity,
          routeScratch,
          Infinity,
          0.08,
          ARTERIAL_COAST_PENALTY,
          true,
        );
        if (found && found.path.length >= 2) {
          registerLandCorridor(found.path, 'arterial');
        }
      }
    }

    // Phase 1B: Heartland Inter-Polity Continental Trunks (`'arterial'` -> `'paved-road'`)
    const polityGroups: Array<{ pid: number; root: Settlement; hubs: Settlement[] }> = [];
    const seenGroupPids = new Set<number>();
    for (const [pid, hubs] of polityArterialHubs.entries()) {
      if (hubs.length === 0) continue;
      const lowHubs = hubs.filter((h) => cells.elevationMeters[h.cellId]! <= 380);
      polityGroups.push({
        pid,
        root: hubs[0]!,
        hubs: lowHubs.length > 0 ? lowHubs : [hubs[0]!],
      });
      seenGroupPids.add(pid);
    }
    if (compCapitals.length >= 1) {
      for (const [pid, pSetts] of settlementsByPolity.entries()) {
        if (seenGroupPids.has(pid)) continue;
        const provs = pSetts.filter((s) => tierRank(s.administrativeTier) >= 2);
        if (provs.length === 0) continue;
        const lowProvs = provs.filter((h) => cells.elevationMeters[h.cellId]! <= 380);
        polityGroups.push({
          pid,
          root: provs[0]!,
          hubs: (lowProvs.length > 0 ? lowProvs : provs).slice(0, 3),
        });
        seenGroupPids.add(pid);
      }
    }

    if (polityGroups.length >= 2) {
      const inTreePids = new Set<number>([polityGroups[0]!.pid]);
      let trunkGuard = 0;
      while (inTreePids.size < polityGroups.length && trunkGuard++ < polityGroups.length + 4) {
        const bridgeCands: Array<{
          src: Settlement;
          dst: Settlement;
          dstPid: number;
          dist: number;
          score: number;
        }> = [];
        for (const gOut of polityGroups) {
          if (inTreePids.has(gOut.pid)) continue;
          for (const gIn of polityGroups) {
            if (!inTreePids.has(gIn.pid)) continue;
            for (const src of gIn.hubs) {
              for (const dst of gOut.hubs) {
                const d = haversineMeters(
                  src.lon,
                  src.lat,
                  dst.lon,
                  dst.lat,
                  meta.planetRadiusMeters,
                );
                const bothCoast =
                  routeSpatial.isCoastalLand[src.cellId] === 1 &&
                  routeSpatial.isCoastalLand[dst.cellId] === 1;
                const bothInland =
                  routeSpatial.isCoastalLand[src.cellId] === 0 &&
                  routeSpatial.isCoastalLand[dst.cellId] === 0;
                const score = d * (bothCoast ? 1.65 : bothInland ? 0.8 : 0.95);
                bridgeCands.push({ src, dst, dstPid: gOut.pid, dist: d, score });
              }
            }
          }
        }
        bridgeCands.sort((x, y) => x.score - y.score);
        if (bridgeCands.length === 0) break;

        let bestBridge: {
          src: Settlement;
          dst: Settlement;
          dstPid: number;
          found: NonNullable<ReturnType<typeof findLandPath>>;
        } | null = null;
        let bestBridgeCost = Infinity;
        let connectedShortcutPid: number | null = null;

        for (const cand of bridgeCands.slice(0, 6)) {
          if (
            shortestEdgeSetMeters(
              cand.src.cellId,
              cand.dst.cellId,
              arterialEdges,
              cand.dist * 1.65,
            ) <=
            cand.dist * 1.65
          ) {
            connectedShortcutPid = cand.dstPid;
            break;
          }
          const found = findLandPath(
            state,
            cand.src.cellId,
            cand.dst.cellId,
            roadGraph,
            settlementCells,
            settlementByCell,
            riverThreshold,
            0,
            bestBridgeCost,
            routeScratch,
            Infinity,
            0.22,
            ARTERIAL_COAST_PENALTY,
            true,
          );
          if (found && found.path.length >= 2 && found.cost < bestBridgeCost) {
            bestBridgeCost = found.cost;
            bestBridge = { src: cand.src, dst: cand.dst, dstPid: cand.dstPid, found };
          }
        }

        if (connectedShortcutPid !== null) {
          inTreePids.add(connectedShortcutPid);
          continue;
        }
        if (!bestBridge) {
          inTreePids.add(bridgeCands[0]!.dstPid);
          continue;
        }
        inTreePids.add(bestBridge.dstPid);
        const terr = inspectPathTerrain(bestBridge.found.path);
        const bridgeCap = Math.max(
          460,
          routeSpatial.cellVisualElev[bestBridge.src.cellId]! + 160,
          routeSpatial.cellVisualElev[bestBridge.dst.cellId]! + 160,
        );
        if (terr.maxElev <= bridgeCap && terr.summitHits === 0) {
          registerLandCorridor(bestBridge.found.path, 'arterial');
        } else {
          registerLandCorridor(bestBridge.found.path, 'secondary');
        }
      }

      // Step 1B.2: Bordering-Kingdom Interior Chords
      const groupByPid = new Map(polityGroups.map((g) => [g.pid, g]));
      const borderingPairs = new Map<string, [number, number]>();
      for (let c = 0; c < mesh.cellCount; c++) {
        if (landComp[c] !== compId) continue;
        const pA = cells.polityId[c]!;
        if (pA <= 0 || !seenGroupPids.has(pA)) continue;
        const s = mesh.cellNeighborOffsets[c]!;
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (landComp[nb] !== compId) continue;
          const pB = cells.polityId[nb]!;
          if (pB <= 0 || pB === pA || !seenGroupPids.has(pB)) continue;
          const lo = Math.min(pA, pB);
          const hi = Math.max(pA, pB);
          const key = `${lo}:${hi}`;
          if (!borderingPairs.has(key)) borderingPairs.set(key, [lo, hi]);
        }
      }

      for (const [pA, pB] of borderingPairs.values()) {
        const gA = groupByPid.get(pA)!;
        const gB = groupByPid.get(pB)!;
        const capDist = haversineMeters(
          gA.root.lon,
          gA.root.lat,
          gB.root.lon,
          gB.root.lat,
          meta.planetRadiusMeters,
        );
        if (
          shortestEdgeSetMeters(gA.root.cellId, gB.root.cellId, arterialEdges, capDist * 2.1) <=
          capDist * 2.1
        ) {
          continue;
        }
        let bestNonCoast: { hA: Settlement; hB: Settlement; dist: number; score: number } | null =
          null;
        let bestAnyHub: { hA: Settlement; hB: Settlement; dist: number; score: number } | null =
          null;
        for (const hA of gA.hubs) {
          for (const hB of gB.hubs) {
            if (hA.cellId === hB.cellId) continue;
            const d = haversineMeters(hA.lon, hA.lat, hB.lon, hB.lat, meta.planetRadiusMeters);
            const bothCoast =
              routeSpatial.isCoastalLand[hA.cellId] === 1 &&
              routeSpatial.isCoastalLand[hB.cellId] === 1;
            const bothInland =
              routeSpatial.isCoastalLand[hA.cellId] === 0 &&
              routeSpatial.isCoastalLand[hB.cellId] === 0;
            const score = d * (bothCoast ? 1.8 : bothInland ? 0.8 : 0.95);
            if (!bestAnyHub || score < bestAnyHub.score) {
              bestAnyHub = { hA, hB, dist: d, score };
            }
            if (!bothCoast && (!bestNonCoast || score < bestNonCoast.score)) {
              bestNonCoast = { hA, hB, dist: d, score };
            }
          }
        }
        const chosen = bestNonCoast ?? bestAnyHub;
        if (!chosen) continue;
        const found = routeLandWithStretch(
          chosen.hA.cellId,
          chosen.hB.cellId,
          chosen.dist,
          0,
          4.8,
          2.6,
          undefined,
          260,
          false,
          ARTERIAL_COAST_PENALTY,
          450,
          true,
        );
        if (found) {
          registerLandCorridor(found.path, 'arterial');
        }
      }
    }

    // Phase 2: Secondary Regional Town Network (`'secondary'` -> `'unpaved-road'`)
    const townsAndCities = compSetts.filter((s) => tierRank(s.administrativeTier) >= 1);
    for (const town of townsAndCities) {
      attachIsolatedSettlement(town, compSetts, 'secondary');
    }

    const { urquhart: townUrq, delaunay: townDel } = computeDelaunayAndUrquhartEdges(
      townsAndCities,
      meta.planetRadiusMeters,
    );
    for (const { a, b, dist } of townUrq) {
      if (a.cellId === b.cellId) continue;
      const samePol = a.polityId > 0 && a.polityId === b.polityId;
      const stretch = samePol ? 1.65 : 1.9;
      if (shortestGraphRoadMeters(a.cellId, b.cellId, dist * stretch) <= dist * stretch) continue;
      let found = routeLandWithStretch(
        a.cellId,
        b.cellId,
        dist,
        samePol ? a.polityId : 0,
        3.6,
        2.35,
        2.35,
        380,
        false,
        1.0,
      );
      if (!found && shortestGraphRoadMeters(a.cellId, b.cellId, dist * 4.8) > dist * 4.8) {
        found = routeLandWithStretch(a.cellId, b.cellId, dist, 0, 6.8, 3.1, undefined, 780, false, 1.0);
      }
      if (found) {
        registerLandCorridor(found.path, 'secondary');
      }
    }

    const maxTownDelDist = Math.min(550_000, landDiagMeters * 0.18);
    for (const { a, b, dist } of townDel) {
      if (a.cellId === b.cellId || dist > maxTownDelDist) continue;
      const samePol = a.polityId > 0 && a.polityId === b.polityId;
      const stretch = samePol ? 1.9 : 2.2;
      if (shortestGraphRoadMeters(a.cellId, b.cellId, dist * stretch) <= dist * stretch) continue;
      const found = routeLandWithStretch(
        a.cellId,
        b.cellId,
        dist,
        samePol ? a.polityId : 0,
        3.4,
        2.25,
        2.25,
        340,
        false,
        1.0,
        650,
      );
      if (found) {
        registerLandCorridor(found.path, 'secondary');
      }
    }

    // Intra-polity domestic cohesion tree so river chains inside a country always link domestically
    for (const [pid, pSetts] of settlementsByPolity.entries()) {
      if (pSetts.length < 2) continue;
      const root = pSetts.find((s) => s.administrativeTier === 'capital') ?? pSetts[0]!;
      const pSettsById = new Set<number>(pSetts.map((s) => s.id));
      const inDomesticTree = new Set<number>([root.id]);
      let domGuard = 0;
      while (inDomesticTree.size < pSetts.length && domGuard++ < pSetts.length + 4) {
        let bestPair: { src: Settlement; dst: Settlement; dist: number } | null = null;
        for (const dst of pSetts) {
          if (inDomesticTree.has(dst.id)) continue;
          for (const src of pSetts) {
            if (!inDomesticTree.has(src.id)) continue;
            const d = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
            if (!bestPair || d < bestPair.dist) {
              bestPair = { src, dst, dist: d };
            }
          }
        }
        if (!bestPair) break;
        const { src, dst, dist } = bestPair;
        inDomesticTree.add(dst.id);
        if (src.cellId === dst.cellId) continue;
        if (
          shortestDomesticGraphRoadMeters(src.cellId, dst.cellId, pid, dist * 2.35) <=
          dist * 2.35
        ) {
          continue;
        }
        const domLongDist = shortestDomesticGraphRoadMeters(src.cellId, dst.cellId, pid, dist * 5.0);
        const found = findLandPath(
          state,
          src.cellId,
          dst.cellId,
          roadGraph,
          settlementCells,
          settlementByCell,
          riverThreshold,
          pid,
          dist * 9.0,
          routeScratch,
          dist * 2.6,
          0.55,
          1.0,
        );
        if (found && found.path.length >= 2 && found.rawMeters <= dist * 2.6) {
          const terr = inspectPathTerrain(found.path);
          if (terr.summitHits > 0 || (Number.isFinite(domLongDist) && terr.excessClimb > 520)) {
            continue;
          }
          const domTier: CorridorTier =
            tierRank(src.administrativeTier) >= 1 && tierRank(dst.administrativeTier) >= 1
              ? 'secondary'
              : 'local';
          registerLandCorridor(found.path, domTier);
          for (const cid of found.path) {
            const onPath = settlementByCell.get(cid);
            if (onPath && pSettsById.has(onPath.id)) {
              inDomesticTree.add(onPath.id);
            }
          }
        }
      }
    }

    // Phase 3: Local Rural Network & All-Settlement Delaunay/Urquhart + 2-Hop Greedy t-Spanner
    // Step 3A: Attach any isolated village onto the road network
    for (const s of compSetts) {
      attachIsolatedSettlement(s, compSetts, 'local');
    }

    // Step 3B: All-settlement Urquhart mesh
    const {
      urquhart: allUrq,
      delaunay: allDel,
    } = computeDelaunayAndUrquhartEdges(compSetts, meta.planetRadiusMeters);
    for (const { a, b, dist } of allUrq) {
      if (a.cellId === b.cellId) continue;
      const samePol = a.polityId > 0 && a.polityId === b.polityId;
      const stretch = samePol ? 1.65 : 1.9;
      if (shortestGraphRoadMeters(a.cellId, b.cellId, dist * stretch) <= dist * stretch) continue;
      let found = routeLandWithStretch(
        a.cellId,
        b.cellId,
        dist,
        samePol ? a.polityId : 0,
        3.4,
        2.3,
        2.3,
        340,
        false,
        1.0,
        620,
      );
      if (!found && shortestGraphRoadMeters(a.cellId, b.cellId, dist * 5.2) > dist * 5.2) {
        found = routeLandWithStretch(a.cellId, b.cellId, dist, 0, 6.5, 3.0, undefined, 720, false, 1.0);
      }
      if (found) {
        const edgeTier: CorridorTier =
          tierRank(a.administrativeTier) >= 1 && tierRank(b.administrativeTier) >= 1
            ? 'secondary'
            : 'local';
        registerLandCorridor(found.path, edgeTier);
      }
    }

    // Step 3C: True metric-radius greedy t-spanner (+ regional Delaunay chords) eliminating flat open-land detours
    const maxDelDist = landDiagMeters * 0.16;
    const maxSpannerDist = Math.max(220_000, Math.min(380_000, landDiagMeters * 0.09));
    const maxSpannerDegLat = (maxSpannerDist / (DEG_TO_RAD * meta.planetRadiusMeters)) * 1.01;
    const spannerSeen = new Set<string>();
    const spannerCandidates: SettlementEdge[] = [];
    for (const edge of allDel) {
      if (edge.dist > maxDelDist) continue;
      const k = pairKeyFor('land', edge.a.id, edge.b.id);
      if (spannerSeen.has(k)) continue;
      spannerSeen.add(k);
      spannerCandidates.push(edge);
    }
    for (let i = 0; i < compSetts.length; i++) {
      const s0 = compSetts[i]!;
      for (let j = i + 1; j < compSetts.length; j++) {
        const s1 = compSetts[j]!;
        if (Math.abs(s0.lat - s1.lat) > maxSpannerDegLat) continue;
        const a = s0.id < s1.id ? s0 : s1;
        const b = s0.id < s1.id ? s1 : s0;
        const k = pairKeyFor('land', a.id, b.id);
        if (spannerSeen.has(k)) continue;
        const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
        if (dist <= maxSpannerDist) {
          spannerSeen.add(k);
          spannerCandidates.push({ a, b, dist });
        }
      }
    }
    spannerCandidates.sort((x, y) => x.dist - y.dist || x.a.id - y.a.id || x.b.id - y.b.id);

    for (const { a, b, dist } of spannerCandidates) {
      if (a.cellId === b.cellId) continue;
      const samePol = a.polityId > 0 && a.polityId === b.polityId;
      const stretch = samePol ? 1.75 : 2.0;
      if (shortestGraphRoadMeters(a.cellId, b.cellId, dist * stretch) <= dist * stretch) continue;
      const found = routeLandWithStretch(
        a.cellId,
        b.cellId,
        dist,
        samePol ? a.polityId : 0,
        3.1,
        2.2,
        2.2,
        300,
        false,
        1.0,
        580,
      );
      if (found) {
        const edgeTier: CorridorTier =
          tierRank(a.administrativeTier) >= 1 && tierRank(b.administrativeTier) >= 1
            ? 'secondary'
            : 'local';
        registerLandCorridor(found.path, edgeTier);
      }
    }
  }

  // Decompose planar road graph into edge-disjoint RoadChains smoothed ONCE (100% shared geometry!)
  if (roadGraph.edges.size > 0) {
    const roadTopoNodes = new Set<number>();
    for (const [cell, nbs] of roadGraph.nodeNeighbors.entries()) {
      if (nbs.size !== 2 || settlementByCell.has(cell)) roadTopoNodes.add(cell);
    }

    interface RoadChain {
      u: number;
      v: number;
      cells: number[];
      pts: Point2D[];
    }
    const roadChainByEdge = new Map<string, RoadChain>();
    const visitedRoadEdges = new Set<string>();
    const sortedRoadNodes = [...roadTopoNodes].sort((a, b) => a - b);

    for (const startNode of sortedRoadNodes) {
      const nbs = [...(roadGraph.nodeNeighbors.get(startNode) ?? [])].sort((a, b) => a - b);
      for (const firstStep of nbs) {
        const fk = roadEdgeKey(startNode, firstStep);
        if (visitedRoadEdges.has(fk)) continue;
        visitedRoadEdges.add(fk);
        const chainCells = [startNode, firstStep];
        let prev = startNode;
        let curr = firstStep;
        while (!roadTopoNodes.has(curr)) {
          const cnbs = roadGraph.nodeNeighbors.get(curr);
          if (!cnbs) break;
          let next = -1;
          for (const cand of cnbs) {
            if (cand !== prev && !visitedRoadEdges.has(roadEdgeKey(curr, cand))) {
              next = cand;
              break;
            }
          }
          if (next === -1) break;
          visitedRoadEdges.add(roadEdgeKey(curr, next));
          chainCells.push(next);
          prev = curr;
          curr = next;
        }
        const pts = smoothSingleRoadChainCoords(state, chainCells, settlementByCell);
        const rch: RoadChain = {
          u: startNode,
          v: chainCells[chainCells.length - 1]!,
          cells: chainCells,
          pts,
        };
        for (let i = 0; i < chainCells.length - 1; i++) {
          roadChainByEdge.set(roadEdgeKey(chainCells[i]!, chainCells[i + 1]!), rch);
        }
      }
    }

    const assembleRoadCoords = (subCells: ReadonlyArray<number>): Float32Array | null => {
      const acc: Point2D[] = [];
      let idx = 0;
      while (idx < subCells.length - 1) {
        const ch = roadChainByEdge.get(roadEdgeKey(subCells[idx]!, subCells[idx + 1]!));
        if (!ch) return null;
        const forward = ch.u === subCells[idx]!;
        const cCells = forward ? ch.cells : [...ch.cells].reverse();
        const cPts = forward ? ch.pts : [...ch.pts].reverse();
        const steps = cCells.length - 1;
        if (idx + steps >= subCells.length) return null;
        for (let k = 1; k <= steps; k++) {
          if (subCells[idx + k] !== cCells[k]) return null;
        }
        if (acc.length === 0) {
          acc.push(...cPts);
        } else {
          // Smoothly chamfer the single crossroads join vertex on dry land if sharp, keeping trunk bit-exact
          const pPrev = acc[acc.length - 2]!;
          const pJoin = acc[acc.length - 1]!;
          const pNext = cPts[1]!;
          const cJoin = subCells[idx]!;
          const q1: Point2D = [
            Math.fround(pPrev[0] * 0.35 + pJoin[0] * 0.65),
            Math.fround(pPrev[1] * 0.35 + pJoin[1] * 0.65),
          ];
          const q2: Point2D = [
            Math.fround(pJoin[0] * 0.65 + pNext[0] * 0.35),
            Math.fround(pJoin[1] * 0.65 + pNext[1] * 0.35),
          ];
          if (
            !settlementByCell.has(cJoin) &&
            segmentStaysDryLand(state, pPrev, q1, cJoin) &&
            segmentStaysDryLand(state, q1, q2, cJoin) &&
            segmentStaysDryLand(state, q2, pNext, cJoin)
          ) {
            acc[acc.length - 1] = q1;
            acc.push(q2, ...cPts.slice(1));
          } else {
            acc.push(...cPts.slice(1));
          }
        }
        idx += steps;
      }
      const flat = new Float32Array(acc.length * 2);
      for (let i = 0; i < acc.length; i++) {
        flat[i * 2] = acc[i]![0];
        flat[i * 2 + 1] = acc[i]![1];
      }
      return flat;
    };

    // Phase 4: Coherent 3-Tier Surface Classification
    const classifyRoadSurface = (
      subCells: ReadonlyArray<number>,
      a: Settlement,
      b: Settlement,
      corridorTier: CorridorTier,
    ): LandRouteSurface => {
      let maxCellElev = 0;
      let maxVisElev = 0;
      let peakOrRidgeHits = 0;
      let hasAlpine = false;
      let hasIce = false;
      let arterialCount = 0;
      let secondaryCount = 0;
      let localCollectorCount = 0;

      for (let i = 0; i < subCells.length; i++) {
        const c = subCells[i]!;
        const el = cells.elevationMeters[c]!;
        const visEl = routeSpatial.cellVisualElev[c]!;
        if (el > maxCellElev) maxCellElev = el;
        if (visEl > maxVisElev) maxVisElev = visEl;
        if (
          i > 0 &&
          i < subCells.length - 1 &&
          !settlementCells.has(c) &&
          routeSpatial.peakClass[c]! >= 3
        ) {
          peakOrRidgeHits++;
        }
        const biome = BIOMES[cells.biomeId[c]!]!;
        if (biome === 'ice') hasIce = true;
        else if (biome === 'alpine') hasAlpine = true;
        if (i < subCells.length - 1) {
          const nb = subCells[i + 1]!;
          const s = mesh.cellNeighborOffsets[c]!;
          const e = mesh.cellNeighborOffsets[c + 1]!;
          for (let ni = s; ni < e; ni++) {
            if (mesh.cellNeighborIds[ni] === nb) {
              const effE = routeSpatial.halfEdgeEffElev[ni]!;
              if (effE > maxVisElev) maxVisElev = effE;
              break;
            }
          }
          const ek = roadEdgeKey(c, nb);
          if (arterialEdges.has(ek)) {
            arterialCount++;
          } else if (secondaryRoadEdges.has(ek)) {
            secondaryCount++;
          } else if ((roadEdgeUseCount.get(ek) ?? 0) >= 4) {
            localCollectorCount++;
          }
        }
      }

      const edgeCount = Math.max(1, subCells.length - 1);
      const arterialFrac = arterialCount / edgeCount;
      const secondaryFrac = secondaryCount / edgeCount;
      const collectorFrac = localCollectorCount / edgeCount;

      const endpointCapElev = Math.max(
        a.administrativeTier === 'capital' ? routeSpatial.cellVisualElev[a.cellId]! : 0,
        b.administrativeTier === 'capital' ? routeSpatial.cellVisualElev[b.cellId]! : 0,
      );
      const maxAllowedPavedVisElev = Math.max(460, endpointCapElev + 160);
      const maxAllowedPavedCellElev = Math.max(410, endpointCapElev + 130);

      if (
        corridorTier === 'arterial' &&
        !hasIce &&
        !hasAlpine &&
        peakOrRidgeHits === 0 &&
        maxCellElev <= maxAllowedPavedCellElev &&
        maxVisElev <= maxAllowedPavedVisElev &&
        arterialFrac >= 0.7
      ) {
        return 'paved-road';
      }
      if (
        !hasIce &&
        !(hasAlpine && maxCellElev > 1750) &&
        maxVisElev <= 720 &&
        !(peakOrRidgeHits > 0 && maxCellElev > 550) &&
        (corridorTier === 'arterial' ||
          corridorTier === 'secondary' ||
          secondaryFrac >= 0.55 ||
          (a.administrativeTier !== 'none' && b.administrativeTier !== 'none') ||
          collectorFrac >= 0.6)
      ) {
        return 'unpaved-road';
      }
      return 'trail';
    };

    const newlyEmittedLandRoutes: Route[] = [];
    const tierOrder: Record<CorridorTier, number> = { arterial: 0, secondary: 1, local: 2 };
    const orderedCorridors = [...rawLandCorridors].sort(
      (x, y) => tierOrder[x.tier] - tierOrder[y.tier],
    );

    for (const { cells: corr, tier: corridorTier } of orderedCorridors) {
      let segStart = 0;
      for (let i = 1; i < corr.length; i++) {
        if (settlementByCell.has(corr[i]!) || i === corr.length - 1) {
          const subCells = corr.slice(segStart, i + 1);
          const a = settlementByCell.get(subCells[0]!);
          const b = settlementByCell.get(subCells[subCells.length - 1]!);
          if (a && b && a.id !== b.id) {
            const pairKey = pairKeyFor('land', a.id, b.id);
            if (!connectedPairs.has(pairKey)) {
              const coords =
                assembleRoadCoords(subCells) ?? buildSafeLandCoordinates(state, subCells, a, b);
              const surface = classifyRoadSurface(subCells, a, b, corridorTier);
              const roadLen = polylineLengthMeters(coords, meta.planetRadiusMeters);
              addLandAdj(a.id, b.id, roadLen);

              const isPaved = surface === 'paved-road';
              const samePolity = a.polityId > 0 && a.polityId === b.polityId;
              const landRoute: Route = {
                id: nextRouteId++,
                medium: 'land',
                surface,
                cellPath: Uint32Array.from(subCells),
                coordinates: coords,
                fromSettlementId: a.id,
                toSettlementId: b.id,
                traffic: {
                  trade: isPaved ? 0.85 : surface === 'unpaved-road' ? 0.45 : 0.25,
                  administrative: samePolity && isPaved ? 0.9 : samePolity ? 0.35 : 0.08,
                  pilgrimage: 0.25,
                  military: isPaved ? 0.55 : 0.18,
                },
                pinned: false,
              };
              routes.push(landRoute);
              newlyEmittedLandRoutes.push(landRoute);
              connectedPairs.add(pairKey);
            }
          }
          segStart = i;
        }
      }
    }

    // Ensure every Sovereign Capital on a multi-settlement landmass anchors into the King's Paved Road network
    // (even high-altitude highland capitals > 2,050m) by promoting its shortest path to an existing paved hub!
    const currentPavedCells = new Set<number>();
    const hasPinnedPavedRoot = new Set<number>();
    for (const r of routes) {
      if (r.medium === 'land' && r.surface === 'paved-road') {
        for (const c of r.cellPath) currentPavedCells.add(c);
        if (r.pinned) {
          hasPinnedPavedRoot.add(r.fromSettlementId);
          hasPinnedPavedRoot.add(r.toSettlementId);
        }
      }
    }
    const settlementByIdLocal = new Map<number, Settlement>(orderedSettlements.map((s) => [s.id, s]));
    const landRoutesBySettlement = new Map<number, Route[]>();
    for (const r of routes) {
      if (r.medium !== 'land') continue;
      let la = landRoutesBySettlement.get(r.fromSettlementId);
      if (!la) {
        la = [];
        landRoutesBySettlement.set(r.fromSettlementId, la);
      }
      la.push(r);
      let lb = landRoutesBySettlement.get(r.toSettlementId);
      if (!lb) {
        lb = [];
        landRoutesBySettlement.set(r.toSettlementId, lb);
      }
      lb.push(r);
    }

    const promoteRouteToPaved = (r: Route): void => {
      r.surface = 'paved-road';
      const sa = settlementByIdLocal.get(r.fromSettlementId);
      const sb = settlementByIdLocal.get(r.toSettlementId);
      const samePol = Boolean(sa && sb && sa.polityId > 0 && sa.polityId === sb.polityId);
      r.traffic.trade = 0.85;
      r.traffic.administrative = samePol ? 0.9 : 0.08;
      r.traffic.military = 0.55;
      for (const c of r.cellPath) currentPavedCells.add(c);
    };

    const routeMaxVisualElev = (r: Route): number => {
      let m = 0;
      for (const c of r.cellPath) {
        const ve = routeSpatial.cellVisualElev[c]!;
        if (ve > m) m = ve;
      }
      return m;
    };

    for (const cap of orderedSettlements) {
      if (cap.administrativeTier !== 'capital') continue;
      const comp = landComp[cap.cellId]!;
      if (comp < 0 || (settlementsByComp.get(comp)?.length ?? 0) < 2) continue;
      if (currentPavedCells.has(cap.cellId)) continue;

      // Lowest-elevation path search from `cap.id` to nearest paved settlement (or lowest incident route)
      const prevRoute = new Map<number, Route | null>([[cap.id, null]]);
      const bestKeyMap = new Map<number, number>([[cap.id, 0]]);
      const capPq = new MinHeap();
      capPq.push(cap.id, 0);
      let targetSid = -1;
      while (capPq.size > 0) {
        const top = capPq.pop()!;
        const sid = top.id;
        if (top.key > (bestKeyMap.get(sid) ?? Infinity) + 1e-6) continue;
        if (sid !== cap.id) {
          const st = settlementByIdLocal.get(sid);
          if (st && currentPavedCells.has(st.cellId)) {
            targetSid = sid;
            break;
          }
        }
        const curMaxVis = Math.floor(top.key / 100);
        const curHops = top.key % 100;
        const inc = landRoutesBySettlement.get(sid) ?? [];
        for (const r of inc) {
          const otherId = r.fromSettlementId === sid ? r.toSettlementId : r.fromSettlementId;
          let onIce = false;
          for (const c of r.cellPath) {
            if (BIOMES[cells.biomeId[c]!] === 'ice') {
              onIce = true;
              break;
            }
          }
          if (onIce) continue;
          const nextMaxVis = Math.max(curMaxVis, Math.round(routeMaxVisualElev(r)));
          const nextKey = nextMaxVis * 100 + Math.min(99, curHops + 1);
          if (nextKey < (bestKeyMap.get(otherId) ?? Infinity)) {
            bestKeyMap.set(otherId, nextKey);
            prevRoute.set(otherId, r);
            capPq.push(otherId, nextKey);
          }
        }
      }
      if (targetSid !== -1) {
        let cur = targetSid;
        while (cur !== cap.id) {
          const r = prevRoute.get(cur);
          if (!r) break;
          promoteRouteToPaved(r);
          cur = r.fromSettlementId === cur ? r.toSettlementId : r.fromSettlementId;
        }
      } else {
        const inc = (landRoutesBySettlement.get(cap.id) ?? [])
          .filter((r) => r.cellPath.every((c) => BIOMES[cells.biomeId[c]!] !== 'ice'))
          .sort(
            (x, y) =>
              routeMaxVisualElev(x) - routeMaxVisualElev(y) ||
              x.cellPath.length - y.cellPath.length ||
              x.id - y.id,
          )[0];
        if (inc) promoteRouteToPaved(inc);
      }
    }

    // Topological Connectedness Filter: every non-pinned `'paved-road'` edge MUST connect to a Capital
    // (or island arterial root on capital-less multi-provincial islands) — zero orphan paved islands!
    const pavedCellAdj = new Map<number, number[]>();
    for (const r of routes) {
      if (r.medium !== 'land' || r.surface !== 'paved-road') continue;
      for (let i = 0; i < r.cellPath.length - 1; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        let au = pavedCellAdj.get(u);
        if (!au) {
          au = [];
          pavedCellAdj.set(u, au);
        }
        au.push(v);
        let av = pavedCellAdj.get(v);
        if (!av) {
          av = [];
          pavedCellAdj.set(v, av);
        }
        av.push(u);
      }
    }

    const validPavedCells = new Set<number>();
    const bfsQueue: number[] = [];
    for (const s of orderedSettlements) {
      if (
        (s.administrativeTier === 'capital' ||
          islandArterialRootCells.has(s.cellId) ||
          hasPinnedPavedRoot.has(s.id)) &&
        pavedCellAdj.has(s.cellId) &&
        !validPavedCells.has(s.cellId)
      ) {
        validPavedCells.add(s.cellId);
        bfsQueue.push(s.cellId);
      }
    }
    for (let qi = 0; qi < bfsQueue.length; qi++) {
      const cur = bfsQueue[qi]!;
      const nbs = pavedCellAdj.get(cur);
      if (!nbs) continue;
      for (const nb of nbs) {
        if (!validPavedCells.has(nb)) {
          validPavedCells.add(nb);
          bfsQueue.push(nb);
        }
      }
    }

    for (const r of newlyEmittedLandRoutes) {
      if (r.surface !== 'paved-road' || r.pinned) continue;
      if (!validPavedCells.has(r.cellPath[0]!)) {
        r.surface = 'unpaved-road';
        const sa = settlementByIdLocal.get(r.fromSettlementId);
        const sb = settlementByIdLocal.get(r.toSettlementId);
        const samePol = Boolean(sa && sb && sa.polityId > 0 && sa.polityId === sb.polityId);
        r.traffic.trade = 0.45;
        r.traffic.administrative = samePol ? 0.35 : 0.08;
        r.traffic.military = 0.18;
      }
    }

    pavedRoadSettlementIds.clear();
    pavedRoadEdges.clear();
    for (const r of routes) {
      if (r.medium === 'land' && r.surface === 'paved-road') {
        pavedRoadSettlementIds.add(r.fromSettlementId);
        pavedRoadSettlementIds.add(r.toSettlementId);
        for (let k = 0; k < r.cellPath.length - 1; k++) {
          pavedRoadEdges.add(roadEdgeKey(r.cellPath[k]!, r.cellPath[k + 1]!));
        }
      }
    }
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

  // 3. Civil-Engineered Mainland Rail Network (`'rail'`, surface: null)
  //    Strictly built atop the Paved Road hierarchy: intentional terminals/spokes/feeders MUST
  //    have a `'paved-road'` connection; dirt-road towns only get a stop as an en-route waystation!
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
