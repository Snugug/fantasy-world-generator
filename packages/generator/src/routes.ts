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
import { MinHeap } from './min-heap.js';
import { generateEngineeredRailRoutes } from './rail.js';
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

class PlanarRoadGraphState {
  readonly edges = new Set<string>();
  readonly nodes = new Set<number>();
  readonly nearRoadNodeCount: Uint8Array;
  readonly nodeNeighbors = new Map<number, Set<number>>();
  readonly segments: Array<{ u: number; v: number; ax: number; ay: number; bx: number; by: number }> = [];

  constructor(
    private readonly state: WorldState,
    readonly nodeNx: Float64Array,
    readonly nodeNy: Float64Array,
  ) {
    this.nearRoadNodeCount = new Uint8Array(state.mesh.cellCount);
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
      this.segments.push({
        u,
        v,
        ax: this.nodeNx[u]!,
        ay: this.nodeNy[u]!,
        bx: this.nodeNx[v]!,
        by: this.nodeNy[v]!,
      });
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
    }
  }

  wouldCrossExisting(u: number, v: number): boolean {
    if (this.edges.has(roadEdgeKey(u, v))) return false;
    const ax = this.nodeNx[u]!;
    const ay = this.nodeNy[u]!;
    const bx = this.nodeNx[v]!;
    const by = this.nodeNy[v]!;
    for (const seg of this.segments) {
      if (seg.u === u || seg.u === v || seg.v === u || seg.v === v) continue;
      if (segmentsProperlyCross2D(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by)) {
        return true;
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
        const existingSub = this.findShortExistingSubpath(u, cellPath[j]!, (j - i) + 4);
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
          if (existLen <= chordLen * 2.05) {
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

function findLandPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  roadGraph: PlanarRoadGraphState,
  settlementCells: ReadonlySet<number>,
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
      return roadGraph.collapseShortBypassChords(path, settlementCells);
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
      if (roadGraph.wouldCrossExisting(cur, nb)) continue;

      const dist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        mesh.cellLon[nb]!,
        mesh.cellLat[nb]!,
        meta.planetRadiusMeters,
      );
      const slope =
        Math.abs(cells.elevationMeters[nb]! - cells.elevationMeters[cur]!) / Math.max(100, dist);
      const eKey = roadEdgeKey(cur, nb);
      const isShared = roadGraph.edges.has(eKey);

      let stepCost: number;
      if (isShared) {
        // Paved/maintained King's Road already exists — travelers reuse it at tiny marginal cost!
        stepCost = dist * (1 + slope * 16) * 0.06;
      } else {
        const elev = Math.max(cells.elevationMeters[cur]!, cells.elevationMeters[nb]!);
        const elevPenalty = elev > 700 ? 1 + Math.pow((elev - 700) / 300, 2.4) : 1.0;
        const slopePenalty = 1 + slope * 160;
        const riverPenalty = cells.runoffFlux[nb]! > riverThreshold ? 3.2 : 1.0;
        const borderPenalty = cells.polityId[nb] !== cells.polityId[cur] ? 1.15 : 1.0;
        const parallelPenalty =
          roadGraph.nodes.has(cur) && roadGraph.nodes.has(nb)
            ? 28.0
            : (!roadGraph.nodes.has(nb) && roadGraph.nearRoadNodeCount[nb]! >= 2) ||
                (!roadGraph.nodes.has(cur) && roadGraph.nearRoadNodeCount[cur]! >= 2)
              ? 14.0
              : 1.0;
        const settlementSnap =
          (settlementCells.has(nb) && nb !== goalCell) ||
          (settlementCells.has(cur) && cur !== startCell)
            ? 0.58
            : 1.0;
        stepCost =
          dist *
          elevPenalty *
          slopePenalty *
          riverPenalty *
          borderPenalty *
          parallelPenalty *
          settlementSnap;
      }

      const tentativeG = curG + stepCost;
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
          ) * 0.06;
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
    const via = findTerrainDeflectedLandCrossing(state, u, v, pU, pV);
    if (via) {
      pts.push(via);
      hints.push(u);
    } else if (!segmentStaysDryLand(state, pU, pV, u)) {
      const edge = getSharedVoronoiEdge(mesh, u, v);
      if (edge) {
        pts.push([Math.fround(edge.midpoint[0]), Math.fround(edge.midpoint[1])]);
        hints.push(u);
      }
    }
    pts.push(pV);
    hints.push(v);
  }

  // 3-pass dry-land-verified Chaikin corner cutting: smooth organic road alignment with ZERO
  // Catmull-Rom overshoot loops and 100% shared geometry across all routes using this chain!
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
        if (segmentStaysDryLand(state, a, r, hA)) {
          nextPts.push(r);
          nextHints.push(hB);
        }
      } else if (i === pts.length - 2) {
        const prevAccepted = nextPts[nextPts.length - 1]!;
        if (
          segmentStaysDryLand(state, prevAccepted, q, hA) &&
          segmentStaysDryLand(state, q, b, hB)
        ) {
          nextPts.push(q);
          nextHints.push(hA);
        }
      } else {
        const prevAccepted = nextPts[nextPts.length - 1]!;
        if (
          segmentStaysDryLand(state, prevAccepted, q, hA) &&
          segmentStaysDryLand(state, q, r, hA)
        ) {
          nextPts.push(q, r);
          nextHints.push(hA, hB);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      }
    }

    const lastPt = pts[pts.length - 1]!;
    const lastHint = hints[hints.length - 1]!;
    if (!segmentStaysDryLand(state, nextPts[nextPts.length - 1]!, lastPt, lastHint)) {
      nextPts.push(pts[pts.length - 2]!);
      nextHints.push(hints[hints.length - 2]!);
    }
    nextPts.push(lastPt);
    nextHints.push(lastHint);
    pts = nextPts;
    hints = nextHints;
  }

  const minCount = (chainCells.length - 1) * 4 + 1;
  while (pts.length < minCount && pts.length >= 2) {
    const exp: Point2D[] = [pts[0]!];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      exp.push([Math.fround((a[0] + b[0]) * 0.5), Math.fround((a[1] + b[1]) * 0.5)], b);
    }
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

  const rawLandCorridors: Array<{ cells: number[]; isRoyalTrunk: boolean }> = [];
  const kingTrunkEdges = new Set<string>();
  const roadEdgeUseCount = new Map<string, number>();

  const registerLandCorridor = (cellPath: number[], isRoyalTrunk: boolean): void => {
    roadGraph.addPath(cellPath);
    rawLandCorridors.push({ cells: cellPath, isRoyalTrunk });
    for (let i = 0; i < cellPath.length - 1; i++) {
      const ek = roadEdgeKey(cellPath[i]!, cellPath[i + 1]!);
      roadEdgeUseCount.set(ek, (roadEdgeUseCount.get(ek) ?? 0) + 1);
      if (isRoyalTrunk) kingTrunkEdges.add(ek);
    }
  };

  const shortestGraphRoadMeters = (startC: number, goalC: number): number => {
    if (!roadGraph.nodes.has(startC) || !roadGraph.nodes.has(goalC)) return Infinity;
    const distMap = new Map<number, number>([[startC, 0]]);
    const pq = new MinHeap();
    pq.push(startC, 0);
    while (pq.size > 0) {
      const top = pq.pop()!;
      if (top.id === goalC) return top.key;
      if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
      const nbs = roadGraph.nodeNeighbors.get(top.id);
      if (!nbs) continue;
      for (const nb of nbs) {
        const d =
          top.key +
          haversineMeters(
            mesh.cellLon[top.id]!,
            mesh.cellLat[top.id]!,
            mesh.cellLon[nb]!,
            mesh.cellLat[nb]!,
            meta.planetRadiusMeters,
          );
        if (d < (distMap.get(nb) ?? Infinity)) {
          distMap.set(nb, d);
          pq.push(nb, d);
        }
      }
    }
    return Infinity;
  };

  for (const [, compSetts] of settlementsByComp.entries()) {
    if (compSetts.length < 2) continue;

    // Tier 1A: King's Road Trunk MST across Capitals & Provincial seats on this landmass
    const royalNodes = compSetts.filter(
      (s) => s.administrativeTier === 'capital' || s.administrativeTier === 'provincial',
    );
    if (royalNodes.length >= 2) {
      const inRoyalTree = new Set<number>([royalNodes[0]!.id]);
      let guard = 0;
      while (inRoyalTree.size < royalNodes.length && guard++ < royalNodes.length + 4) {
        let bestPair: { src: Settlement; dst: Settlement; dist: number } | null = null;
        for (const dst of royalNodes) {
          if (inRoyalTree.has(dst.id)) continue;
          for (const src of royalNodes) {
            if (!inRoyalTree.has(src.id)) continue;
            const d = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
            if (!bestPair || d < bestPair.dist) {
              bestPair = { src, dst, dist: d };
            }
          }
        }
        if (!bestPair) break;
        const path = findLandPath(
          state,
          bestPair.src.cellId,
          bestPair.dst.cellId,
          roadGraph,
          settlementCells,
          riverThreshold,
        );
        inRoyalTree.add(bestPair.dst.id);
        if (path && path.length >= 2) {
          registerLandCorridor(path, true);
          for (const cid of path) {
            const s = settlementByCell.get(cid);
            if (s && (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial')) {
              inRoyalTree.add(s.id);
            }
          }
        }
      }

      // Add up to 2 inter-royal King's Highway loops only when current road distance detours > 2.0x
      const royalCapitals = royalNodes.filter((s) => s.administrativeTier === 'capital');
      const royalChords: Array<{ a: Settlement; b: Settlement; d: number }> = [];
      for (let i = 0; i < royalCapitals.length; i++) {
        for (let j = i + 1; j < royalCapitals.length; j++) {
          const a = royalCapitals[i]!;
          const b = royalCapitals[j]!;
          royalChords.push({
            a,
            b,
            d: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
          });
        }
      }
      royalChords.sort((x, y) => x.d - y.d);
      let addedRoyalChords = 0;
      for (const { a, b, d } of royalChords.slice(0, 5)) {
        if (addedRoyalChords >= 2) break;
        if (shortestGraphRoadMeters(a.cellId, b.cellId) <= d * 2.05) continue;
        const path = findLandPath(state, a.cellId, b.cellId, roadGraph, settlementCells, riverThreshold);
        if (path && path.length >= 2) {
          registerLandCorridor(path, true);
          addedRoyalChords++;
        }
      }
    }

    // Tier 1B: Connect remaining towns/villages into the King's Road network + genuine unpaved shortcuts
    for (const a of compSetts) {
      const neighbors = compSetts
        .filter((b) => b.id !== a.id)
        .map((b) => ({
          b,
          dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
        }))
        .sort((x, y) => x.dist - y.dist);

      const isAlreadyOnRoad = roadGraph.nodes.has(a.cellId);
      if (!isAlreadyOnRoad) {
        // Connect first to nearest settlement already on the road network (or nearest neighbor if empty)
        const onRoadTarget =
          neighbors.find((n) => roadGraph.nodes.has(n.b.cellId)) ?? neighbors[0];
        if (onRoadTarget) {
          const path = findLandPath(
            state,
            a.cellId,
            onRoadTarget.b.cellId,
            roadGraph,
            settlementCells,
            riverThreshold,
          );
          if (path && path.length >= 2) {
            const isMajor = tierRank(a.administrativeTier) >= 2 && tierRank(onRoadTarget.b.administrativeTier) >= 2;
            registerLandCorridor(path, isMajor);
          }
        }
      }

      // Optional single overland/mountain shortcut ONLY if existing road detours > 2.25x straight-line distance
      const maxShortcutChecks = a.administrativeTier === 'none' ? 1 : 2;
      for (const { b, dist } of neighbors.slice(0, maxShortcutChecks)) {
        const existingRoad = shortestGraphRoadMeters(a.cellId, b.cellId);
        if (existingRoad <= dist * 2.25) continue;
        const path = findLandPath(state, a.cellId, b.cellId, roadGraph, settlementCells, riverThreshold);
        if (path && path.length >= 2) {
          const isMajor = tierRank(a.administrativeTier) >= 2 && tierRank(b.administrativeTier) >= 2;
          registerLandCorridor(path, isMajor);
          break;
        }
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

    const classifyRoadSurface = (
      subCells: ReadonlyArray<number>,
      a: Settlement,
      b: Settlement,
      isRoyalCorridor: boolean,
    ): LandRouteSurface => {
      let maxElev = 0;
      let maxSlope = 0;
      let hasAlpineOrIce = false;
      let kingEdgeFrac = 0;
      let heavyUseEdges = 0;

      for (let i = 0; i < subCells.length; i++) {
        const c = subCells[i]!;
        const el = cells.elevationMeters[c]!;
        if (el > maxElev) maxElev = el;
        const biome = BIOMES[cells.biomeId[c]!]!;
        if (biome === 'alpine' || biome === 'ice') hasAlpineOrIce = true;
        if (i < subCells.length - 1) {
          const nb = subCells[i + 1]!;
          const d = Math.max(
            200,
            haversineMeters(
              mesh.cellLon[c]!,
              mesh.cellLat[c]!,
              mesh.cellLon[nb]!,
              mesh.cellLat[nb]!,
              meta.planetRadiusMeters,
            ),
          );
          const sl = Math.abs(cells.elevationMeters[nb]! - el) / d;
          if (sl > maxSlope) maxSlope = sl;
          const ek = roadEdgeKey(c, nb);
          if (kingTrunkEdges.has(ek)) kingEdgeFrac++;
          if ((roadEdgeUseCount.get(ek) ?? 0) >= 3) heavyUseEdges++;
        }
      }

      const edgeCount = Math.max(1, subCells.length - 1);
      const realisticToPave = maxElev <= 1350 && maxSlope <= 0.072 && !hasAlpineOrIce;
      const isKingHighway =
        isRoyalCorridor ||
        kingEdgeFrac / edgeCount >= 0.6 ||
        (heavyUseEdges / edgeCount >= 0.65 &&
          a.administrativeTier !== 'none' &&
          b.administrativeTier !== 'none');

      if (isKingHighway && realisticToPave) {
        return 'paved-road';
      }
      if (
        hasAlpineOrIce ||
        maxElev > 1600 ||
        (a.administrativeTier === 'none' && b.administrativeTier === 'none') ||
        (a.administrativeTier === 'none' || b.administrativeTier === 'none') && !isKingHighway
      ) {
        return 'trail';
      }
      return 'unpaved-road';
    };

    for (const { cells: corr, isRoyalTrunk } of rawLandCorridors) {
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
              const surface = classifyRoadSurface(subCells, a, b, isRoyalTrunk);
              const roadLen = polylineLengthMeters(coords, meta.planetRadiusMeters);
              addLandAdj(a.id, b.id, roadLen);

              const isPaved = surface === 'paved-road';
              const samePolity = a.polityId > 0 && a.polityId === b.polityId;
              routes.push({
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
              });
              connectedPairs.add(pairKey);
            }
          }
          segStart = i;
        }
      }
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

  // 3. Civil-Engineered Mainland Rail Network (`'rail'`, surface: null)
  const pinnedRailRoutes = routes.filter((r) => r.medium === 'rail');
  const synthesizedRails = generateEngineeredRailRoutes(
    state,
    orderedSettlements,
    riverThreshold,
    nextRouteId,
    pinnedRailRoutes,
  );
  for (const railRoute of synthesizedRails) {
    routes.push(railRoute);
    nextRouteId = Math.max(nextRouteId, railRoute.id + 1);
    connectedPairs.add(pairKeyFor('rail', railRoute.fromSettlementId, railRoute.toSettlementId));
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

    const targetSeatCount = Math.min(
      orderedSettlements.length,
      Math.max(5, Math.min(8, polities.length)),
    );
    const extraMajorTarget = Math.max(0, targetSeatCount - arcaneSeats.length);
    const majorRanked = orderedSettlements
      .filter((s) => !chosenIds.has(s.id))
      .map((s) => ({
        s,
        score: tierRank(s.administrativeTier) * 2.0 + teleRng.next() * 1.1,
      }))
      .sort((x, y) => y.score - x.score || x.s.id - y.s.id);

    for (let i = 0; i < Math.min(extraMajorTarget, majorRanked.length); i++) {
      if (arcaneSeats.length >= targetSeatCount) break;
      arcaneSeats.push(majorRanked[i]!.s);
      chosenIds.add(majorRanked[i]!.s.id);
    }

    // Build a connected, strictly planar Gabriel + MST ley-line lattice in Web Mercator space
    // so proximate arcane seats (e.g. Valhaven <-> Mistreach, Oakkeep <-> Ravenwatch <-> Highcrest)
    // always link naturally while bridging continents cleanly without criss-crossing spaghetti!
    if (arcaneSeats.length >= 2) {
      const seatMerc = arcaneSeats.map((s) => lonLatToMercatorNormalized(s.lon, s.lat));
      const allCandEdges: Array<{
        i: number;
        j: number;
        distSq: number;
        isGabriel: boolean;
      }> = [];

      for (let i = 0; i < arcaneSeats.length; i++) {
        const [xi, yi] = seatMerc[i]!;
        for (let j = i + 1; j < arcaneSeats.length; j++) {
          const [xj, yj] = seatMerc[j]!;
          const distSq = (xj - xi) * (xj - xi) + (yj - yi) * (yj - yi);
          const mx = (xi + xj) * 0.5;
          const my = (yi + yj) * 0.5;
          const radiusSq = distSq * 0.25;

          let isGabriel = true;
          for (let k = 0; k < arcaneSeats.length; k++) {
            if (k === i || k === j) continue;
            const [xk, yk] = seatMerc[k]!;
            const dkSq = (xk - mx) * (xk - mx) + (yk - my) * (yk - my);
            if (dkSq < radiusSq * 0.85) {
              isGabriel = false;
              break;
            }
          }
          allCandEdges.push({ i, j, distSq, isGabriel });
        }
      }
      allCandEdges.sort((a, b) => a.distSq - b.distSq);

      // 1. Kruskal Euclidean MST guarantees 100% global connectivity across continents
      const parent = arcaneSeats.map((_, idx) => idx);
      const findRoot = (x: number): number => {
        while (parent[x] !== x) {
          parent[x] = parent[parent[x]!]!;
          x = parent[x]!;
        }
        return x;
      };

      const acceptedLeyEdges: Array<{ i: number; j: number }> = [];
      const acceptedSet = new Set<string>();
      const crossesAccepted = (i: number, j: number): boolean => {
        const [ax, ay] = seatMerc[i]!;
        const [bx, by] = seatMerc[j]!;
        for (const e of acceptedLeyEdges) {
          if (e.i === i || e.i === j || e.j === i || e.j === j) continue;
          const [cx, cy] = seatMerc[e.i]!;
          const [dx, dy] = seatMerc[e.j]!;
          if (segmentsProperlyCross2D(ax, ay, bx, by, cx, cy, dx, dy)) return true;
        }
        return false;
      };

      for (const e of allCandEdges) {
        const ri = findRoot(e.i);
        const rj = findRoot(e.j);
        if (ri !== rj) {
          parent[ri] = rj;
          acceptedLeyEdges.push({ i: e.i, j: e.j });
          acceptedSet.add(`${e.i}:${e.j}`);
        }
      }

      // 2. Add remaining planar Gabriel Graph edges (regional arcane triangles & secondary sea bridges)
      for (const e of allCandEdges) {
        if (!e.isGabriel || acceptedSet.has(`${e.i}:${e.j}`)) continue;
        if (crossesAccepted(e.i, e.j)) continue;
        acceptedLeyEdges.push({ i: e.i, j: e.j });
        acceptedSet.add(`${e.i}:${e.j}`);
      }

      for (const { i, j } of acceptedLeyEdges) {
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
          traffic: { trade: 0.35, administrative: 0.7, pilgrimage: 0.55, military: 0.45 },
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
