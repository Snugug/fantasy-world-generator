import {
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
import { MinHeap } from './min-heap.js';
import { scoreCellHabitability } from './polities.js';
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
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = x0 + (x1 - x0) * t;
    const lat = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (!isDryLandCell(state, hint)) return false;
  }
  return true;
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
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = x0 + (x1 - x0) * t;
    const lat = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon, lat, hint);
    if (!isOceanCell(state, hint)) return false;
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
  let hint = hintCell;
  for (let s = 0; s <= 16; s++) {
    const t = s / 16;
    const lon = x0 + (x1 - x0) * t;
    const lat = y0 + (y1 - y0) * t;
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
  const edge = getSharedVoronoiEdge(state.mesh, u, v);
  if (!edge) return null;

  // Deflect subtly away from whichever side of the shared Voronoi edge has steeper/higher terrain
  const c0 = findNearestCell(state.mesh, edge.v0[0], edge.v0[1], u);
  const c1 = findNearestCell(state.mesh, edge.v1[0], edge.v1[1], u);
  const h0 = Math.max(0, state.cells.elevationMeters[c0]!);
  const h1 = Math.max(0, state.cells.elevationMeters[c1]!);
  const preferredAlpha = h0 > h1 + 40 ? 0.6 : h1 > h0 + 40 ? 0.4 : 0.5;

  const alphas = [preferredAlpha, 0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85];
  for (const alpha of alphas) {
    const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
    const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
    // Blend slightly with center-to-center midpoint so consecutive anchors form gentle organic curves
    const cand: Point2D = [
      Math.fround(ex * 0.72 + (pU[0] + pV[0]) * 0.5 * 0.28),
      Math.fround(ey * 0.72 + (pU[1] + pV[1]) * 0.5 * 0.28),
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
    const via = findTerrainDeflectedLandCrossing(state, u, v, pU, pV);
    if (via) {
      anchors.push(via);
      hints.push(u);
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

function findSafeOceanCrossing(
  state: WorldState,
  u: number,
  v: number,
): Point2D | 'direct' | null {
  const { mesh } = state;
  const pU: Point2D = [mesh.cellLon[u]!, mesh.cellLat[u]!];
  const pV: Point2D = [mesh.cellLon[v]!, mesh.cellLat[v]!];
  const edge = getSharedVoronoiEdge(mesh, u, v);
  if (!edge) return null;

  for (const alpha of [0.5, 0.35, 0.65, 0.2, 0.8]) {
    const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
    const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
    const blended: Point2D = [
      Math.fround(ex * 0.72 + (pU[0] + pV[0]) * 0.5 * 0.28),
      Math.fround(ey * 0.72 + (pU[1] + pV[1]) * 0.5 * 0.28),
    ];
    if (segmentStaysOcean(state, pU, blended, u) && segmentStaysOcean(state, blended, pV, v)) {
      return blended;
    }
    const raw: Point2D = [Math.fround(ex), Math.fround(ey)];
    if (segmentStaysOcean(state, pU, raw, u) && segmentStaysOcean(state, raw, pV, v)) {
      return raw;
    }
  }

  if (segmentStaysOcean(state, pU, pV, u)) {
    return 'direct';
  }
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

  const spans = sampleCentripetalCatmullRomSpans(oceanAnchors, 5);
  const fullCoords: number[] = [];

  const fromSettlementPt: Point2D = [
    Math.fround(fromSettlement.lon),
    Math.fround(fromSettlement.lat),
  ];
  if (
    segmentStaysHarborOrOcean(
      state,
      fromSettlementPt,
      fromHarborPt,
      fromSettlement.cellId,
      fromSettlement.cellId,
    )
  ) {
    fullCoords.push(fromSettlementPt[0], fromSettlementPt[1]);
  }

  fullCoords.push(Math.fround(oceanAnchors[0]![0]), Math.fround(oceanAnchors[0]![1]));

  for (let k = 0; k < spans.length; k++) {
    const span = spans[k]!;
    const hint = oceanHints[k]!;

    let spanSafe = true;
    for (let s = 0; s < span.length - 1; s++) {
      const q0: Point2D = [Math.fround(span[s]![0]), Math.fround(span[s]![1])];
      const q1: Point2D = [Math.fround(span[s + 1]![0]), Math.fround(span[s + 1]![1])];
      if (!segmentStaysOcean(state, q0, q1, hint)) {
        spanSafe = false;
        break;
      }
    }

    if (spanSafe) {
      for (let s = 1; s < span.length; s++) {
        fullCoords.push(Math.fround(span[s]![0]), Math.fround(span[s]![1]));
      }
    } else {
      const a0 = oceanAnchors[k]!;
      const a1 = oceanAnchors[k + 1]!;
      if (segmentStaysOcean(state, a0, a1, hint)) {
        for (let s = 1; s <= 5; s++) {
          const u = s / 5;
          fullCoords.push(
            Math.fround(a0[0] + (a1[0] - a0[0]) * u),
            Math.fround(a0[1] + (a1[1] - a0[1]) * u),
          );
        }
      } else {
        fullCoords.push(Math.fround(a1[0]), Math.fround(a1[1]));
      }
    }
  }

  const toSettlementPt: Point2D = [Math.fround(toSettlement.lon), Math.fround(toSettlement.lat)];
  if (
    segmentStaysHarborOrOcean(
      state,
      toHarborPt,
      toSettlementPt,
      toSettlement.cellId,
      lastOcean,
    )
  ) {
    fullCoords.push(toSettlementPt[0], toSettlementPt[1]);
  }

  return Float32Array.from(fullCoords);
}

function findLandPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  existingRoadEdges: Set<string>,
  riverThreshold: number,
): number[] | null {
  const { meta, mesh, cells } = state;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const n = mesh.cellCount;
  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  gScore[startCell] = 0;
  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      return path;
    }

    if (closed[cur]) continue;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed[nb]) continue;
      if (!isDryLandCell(state, nb)) continue;
      if (!getSharedVoronoiEdge(mesh, cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const elev = Math.max(cells.elevationMeters[cur]!, cells.elevationMeters[nb]!);
      const elevPenalty = elev > 700 ? 1 + Math.pow((elev - 700) / 300, 2.4) : 1.0;
      const slope =
        Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[cur]!) / Math.max(100, dist);
      const slopePenalty = 1 + slope * 160;
      const riverPenalty = cells.runoffFlux[nb]! > riverThreshold ? 3.2 : 1.0;
      const borderPenalty = cells.polityId[nb] !== cells.polityId[cur] ? 1.25 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const trunkDiscount = existingRoadEdges.has(edgeKey) ? 0.22 : 1.0;

      const tentativeG =
        curG + dist * elevPenalty * slopePenalty * riverPenalty * borderPenalty * trunkDiscount;
      if (tentativeG < gScore[nb]!) {
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            goalLon,
            goalLat,
            meta.planetRadiusMeters,
          ) * 0.2;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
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
): { oceanPath: number[]; lengthMeters: number } | null {
  const { meta, mesh, cells } = state;
  const startOceans = getAdjacentOceanCells(state, fromSettlement.cellId);
  const goalOceans = getAdjacentOceanCells(state, toSettlement.cellId);
  if (startOceans.length === 0 || goalOceans.length === 0) return null;

  const goalSet = new Set<number>(goalOceans);
  const n = mesh.cellCount;
  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const rawMeters = new Float64Array(n);
  rawMeters.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  const open = new MinHeap();
  for (const sc of startOceans) {
    const entryDist = haversineMeters(
      fromSettlement.lon,
      fromSettlement.lat,
      mesh.cellLon[sc]!,
      mesh.cellLat[sc]!,
      meta.planetRadiusMeters,
    );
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

    if (closed[cur]) continue;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const curM = rawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed[nb]) continue;
      if (!isOceanCell(state, nb)) continue;
      if (!findSafeOceanCrossing(state, cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const shelfDiscount = cells.elevationMeters[nb]! > -600 ? 0.85 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const laneDiscount = existingSeaEdges.has(edgeKey) ? 0.3 : 1.0;

      const tentativeG = curG + dist * shelfDiscount * laneDiscount;
      if (tentativeG < gScore[nb]!) {
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        rawMeters[nb] = curM + dist;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            toSettlement.lon,
            toSettlement.lat,
            meta.planetRadiusMeters,
          ) * 0.24;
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

function findRailPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  existingRailEdges: Set<string>,
  riverThreshold: number,
): number[] | null {
  const { meta, mesh, cells } = state;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const n = mesh.cellCount;
  const gScore = new Float64Array(n);
  gScore.fill(Infinity);
  const cameFrom = new Int32Array(n);
  cameFrom.fill(-1);
  const closed = new Uint8Array(n);

  gScore[startCell] = 0;
  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      return path;
    }

    if (closed[cur]) continue;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (closed[nb]) continue;
      if (!isDryLandCell(state, nb)) continue;
      if (!getSharedVoronoiEdge(mesh, cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const elev = Math.max(cells.elevationMeters[cur]!, cells.elevationMeters[nb]!);
      const elevPenalty = elev > 650 ? 1 + Math.pow((elev - 650) / 260, 2.5) : 1.0;
      const slope =
        Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[cur]!) / Math.max(100, dist);
      // Heavy quadratic grade penalty `1 + (slope * 18)^2` + valley corridor preference
      const gradePenalty = (1 + Math.pow(slope * 18, 2)) * (1 + Math.pow(slope * 160, 2) * 0.35);
      const valleyBonus =
        cells.runoffFlux[nb]! > 3.5 && cells.runoffFlux[nb]! <= riverThreshold ? 0.84 : 1.0;
      const bridgePenalty = cells.runoffFlux[nb]! > riverThreshold ? 2.6 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const trunkDiscount = existingRailEdges.has(edgeKey) ? 0.25 : 1.0;

      const tentativeG =
        curG +
        dist * elevPenalty * gradePenalty * valleyBonus * bridgePenalty * trunkDiscount;
      if (tentativeG < gScore[nb]!) {
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        const h =
          haversineMeters(
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            goalLon,
            goalLat,
            meta.planetRadiusMeters,
          ) * 0.2;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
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

  const existingRoadEdges = new Set<string>();
  const existingSeaEdges = new Set<string>();
  const existingRailEdges = new Set<string>();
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
      for (let i = 0; i < r.cellPath.length - 1; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingRoadEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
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
    } else if (r.medium === 'rail') {
      for (let i = 0; i < r.cellPath.length - 1; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingRailEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
    }
  }

  // 1. Land road network with strong valley/pass trunk bundling
  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );

  for (const a of orderedSettlements) {
    const sorted = settlements
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxLinks =
      a.administrativeTier === 'capital' ? 4 : a.administrativeTier === 'provincial' ? 3 : 2;
    let built = 0;

    for (const { b } of sorted) {
      if (built >= maxLinks) break;
      const pairKey = pairKeyFor('land', a.id, b.id);
      if (connectedPairs.has(pairKey)) {
        built++;
        continue;
      }

      const cellPath = findLandPath(state, a.cellId, b.cellId, existingRoadEdges, riverThreshold);
      if (!cellPath || cellPath.length < 2) continue;

      for (let i = 0; i < cellPath.length - 1; i++) {
        const u = cellPath[i]!;
        const v = cellPath[i + 1]!;
        existingRoadEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }

      const isMajor =
        (a.administrativeTier === 'capital' || a.administrativeTier === 'provincial') &&
        (b.administrativeTier === 'capital' || b.administrativeTier === 'provincial');
      const surface: LandRouteSurface = isMajor
        ? 'paved-road'
        : a.administrativeTier !== 'none' && b.administrativeTier !== 'none'
          ? 'unpaved-road'
          : 'trail';

      const coords = buildSafeLandCoordinates(state, cellPath, a, b);
      const roadLen = polylineLengthMeters(coords, meta.planetRadiusMeters);
      addLandAdj(a.id, b.id, roadLen);

      const samePolity = a.polityId > 0 && a.polityId === b.polityId;
      routes.push({
        id: nextRouteId++,
        medium: 'land',
        surface,
        cellPath: Uint32Array.from(cellPath),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: {
          trade: isMajor ? 0.85 : 0.4,
          administrative: samePolity && isMajor ? 0.9 : samePolity ? 0.35 : 0.05,
          pilgrimage: 0.25,
          military: isMajor ? 0.55 : 0.15,
        },
        pinned: false,
      });

      connectedPairs.add(pairKey);
      built++;
    }
  }

  // 2. Authentic Ocean A* Sea Lanes between harbor-capable coastal settlements
  const harbors = orderedSettlements.filter(
    (s) => getAdjacentOceanCells(state, s.cellId).length > 0,
  );
  let seaRouteCount = 0;
  const maxSeaRoutes = 10;

  for (let i = 0; i < harbors.length && seaRouteCount < maxSeaRoutes; i++) {
    const a = harbors[i]!;
    const candidates = harbors
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    let portLinks = 0;
    const maxPortLinks = a.administrativeTier === 'capital' ? 2 : 1;

    for (const { b } of candidates) {
      if (portLinks >= maxPortLinks || seaRouteCount >= maxSeaRoutes) break;
      const seaKey = pairKeyFor('sea', a.id, b.id);
      if (connectedPairs.has(seaKey)) {
        portLinks++;
        continue;
      }

      const seaResult = findSeaPath(state, a, b, existingSeaEdges);
      if (!seaResult || seaResult.oceanPath.length === 0) continue;

      const landDist = shortestLandNetworkDistance(landNetworkAdj, a.id, b.id);
      if (Number.isFinite(landDist) && seaResult.lengthMeters > landDist * 4.0) {
        continue;
      }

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
      portLinks++;
      seaRouteCount++;
    }
  }

  // 3. Mainland Rail Network (`'rail'`, surface: null) with heavy grade penalty (`1 + (slope * 18)^2`)
  const majorRailHubs = orderedSettlements.filter(
    (s) => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial',
  );
  const municipalCandidates = orderedSettlements
    .filter((s) => s.administrativeTier === 'municipal')
    .map((s) => {
      const elev = cells.elevationMeters[s.cellId]!;
      const miningBonus = elev > 480 ? 0.35 : 0;
      const riverBonus = Math.min(0.35, cells.runoffFlux[s.cellId]! / 35);
      const popScore = s.population > 500 ? s.population / 18_000 : 0;
      return {
        s,
        score: scoreCellHabitability(state, s.cellId) + miningBonus + riverBonus + popScore,
      };
    })
    .sort((x, y) => y.score - x.score || x.s.id - y.s.id)
    .slice(0, 6)
    .map((x) => x.s);

  const railHubSet = new Set<number>([
    ...majorRailHubs.map((s) => s.id),
    ...municipalCandidates.map((s) => s.id),
  ]);
  if (railHubSet.size < 8) {
    for (const s of orderedSettlements) {
      if (railHubSet.size >= Math.min(8, orderedSettlements.length)) break;
      railHubSet.add(s.id);
    }
  }
  const railHubs = orderedSettlements.filter((s) => railHubSet.has(s.id));

  let railRouteCount = 0;
  const maxRailRoutes = 14;
  for (let i = 0; i < railHubs.length && railRouteCount < maxRailRoutes; i++) {
    const a = railHubs[i]!;
    const candidates = railHubs
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxHubLinks = a.administrativeTier === 'capital' ? 2 : 1;
    let built = 0;

    for (const { b } of candidates) {
      if (built >= maxHubLinks || railRouteCount >= maxRailRoutes) break;
      const railKey = pairKeyFor('rail', a.id, b.id);
      if (connectedPairs.has(railKey)) {
        built++;
        continue;
      }

      const cellPath = findRailPath(state, a.cellId, b.cellId, existingRailEdges, riverThreshold);
      if (!cellPath || cellPath.length < 2) continue;

      for (let k = 0; k < cellPath.length - 1; k++) {
        const u = cellPath[k]!;
        const v = cellPath[k + 1]!;
        existingRailEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }

      const coords = buildSafeLandCoordinates(state, cellPath, a, b);
      const samePolity = a.polityId > 0 && a.polityId === b.polityId;
      routes.push({
        id: nextRouteId++,
        medium: 'rail',
        surface: null,
        cellPath: Uint32Array.from(cellPath),
        coordinates: coords,
        fromSettlementId: a.id,
        toSettlementId: b.id,
        traffic: {
          trade: 0.9,
          administrative: samePolity ? 0.8 : 0.25,
          pilgrimage: 0.2,
          military: 0.65,
        },
        pinned: false,
      });

      connectedPairs.add(railKey);
      built++;
      railRouteCount++;
    }
  }

  // 4. Airship Skyways (`'airship'`, surface: null, 20-vertex bowed arcs ~8% of chord)
  if (settlements.length >= 4) {
    const airRng = createPrng(deriveSeed(meta.worldSeed, 'routes:airship'));
    const harborIds = new Set<number>(harbors.map((h) => h.id));
    const airCandidates = orderedSettlements
      .map((s) => {
        const capBonus = s.administrativeTier === 'capital' ? 3.2 : s.administrativeTier === 'provincial' ? 1.4 : 0.3;
        const portBonus = harborIds.has(s.id) ? 1.3 : 0;
        const highlandBonus = cells.elevationMeters[s.cellId]! > 500 ? 1.5 : 0;
        const jitter = airRng.next() * 0.35;
        return { s, score: capBonus + portBonus + highlandBonus + jitter };
      })
      .sort((x, y) => y.score - x.score || x.s.id - y.s.id);

    const hubLimit = Math.min(airCandidates.length, Math.max(4, Math.min(9, Math.ceil(settlements.length * 0.22))));
    const airHubs = airCandidates.slice(0, hubLimit).map((x) => x.s);
    const targetAirRoutes = Math.max(3, Math.min(8, Math.floor(settlements.length / 7)));
    let airCount = 0;

    // Connect spanning chain + long-range cross-links across seas & mountains
    const airPairs: Array<[Settlement, Settlement]> = [];
    for (let i = 0; i < airHubs.length - 1; i++) {
      airPairs.push([airHubs[i]!, airHubs[i + 1]!]);
    }
    if (airHubs.length >= 3) {
      airPairs.push([airHubs[airHubs.length - 1]!, airHubs[0]!]);
    }
    for (let i = 0; i < airHubs.length; i++) {
      for (let j = i + 2; j < airHubs.length; j++) {
        airPairs.push([airHubs[i]!, airHubs[j]!]);
      }
    }

    for (const [a, b] of airPairs) {
      if (airCount >= targetAirRoutes) break;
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
        traffic: { trade: 0.75, administrative: 0.6, pilgrimage: 0.25, military: 0.5 },
        pinned: false,
      });
      connectedPairs.add(airKey);
      airCount++;
    }
  }

  // 5. Arcane Teleportation Network (`'teleportation'`, surface: null, straight Mercator ley lines)
  if (settlements.length >= 3) {
    const teleRng = createPrng(deriveSeed(meta.worldSeed, 'routes:teleport'));
    const polityMap = new Map<number, Polity>(polities.map((p) => [p.id, p]));

    const arcaneSeats: Settlement[] = [];
    const chosenIds = new Set<number>();

    for (const s of orderedSettlements) {
      if (s.administrativeTier !== 'capital') continue;
      const p = polityMap.get(s.polityId);
      if (p && (p.regime === 'magocracy' || p.regime === 'theocracy')) {
        arcaneSeats.push(s);
        chosenIds.add(s.id);
      }
    }

    const extraMajorTarget = Math.min(5, Math.max(3, 5 - arcaneSeats.length));
    const majorRanked = orderedSettlements
      .filter((s) => !chosenIds.has(s.id))
      .map((s) => ({
        s,
        score: tierRank(s.administrativeTier) * 2.0 + teleRng.next() * 1.1,
      }))
      .sort((x, y) => y.score - x.score || x.s.id - y.s.id);

    for (let i = 0; i < Math.min(extraMajorTarget, majorRanked.length); i++) {
      if (arcaneSeats.length >= 6) break;
      arcaneSeats.push(majorRanked[i]!.s);
      chosenIds.add(majorRanked[i]!.s.id);
    }

    const targetTeleRoutes = Math.max(2, Math.min(5, arcaneSeats.length));
    let teleCount = 0;
    const telePairs: Array<[Settlement, Settlement]> = [];
    for (let i = 0; i < arcaneSeats.length - 1; i++) {
      telePairs.push([arcaneSeats[i]!, arcaneSeats[i + 1]!]);
    }
    if (arcaneSeats.length >= 3) {
      telePairs.push([arcaneSeats[arcaneSeats.length - 1]!, arcaneSeats[0]!]);
    }

    for (const [a, b] of telePairs) {
      if (teleCount >= targetTeleRoutes) break;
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
        traffic: { trade: 0.35, administrative: 0.7, pilgrimage: 0.55, military: 0.45 },
        pinned: false,
      });
      connectedPairs.add(teleKey);
      teleCount++;
    }
  }

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
}
