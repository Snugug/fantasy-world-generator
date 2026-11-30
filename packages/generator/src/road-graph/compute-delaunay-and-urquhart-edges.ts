// `halfEdgeIndex`, `roadEdgeKey`, `segmentsProperlyCross2D`, `SettlementEdge`, `SettlementProximityGraph`, `computeDelaunayAndUrquhartEdges` and what goes with them.
import { haversineMeters, lonLatToMercatorNormalized } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { DEG_TO_RAD } from './get-route-spatial-cache.js';
import {
  planarRoadGraphStateAddPath,
  planarRoadGraphStateCollapseShortBypassChords,
  planarRoadGraphStateCrossesExisting,
  planarRoadGraphStateFindShortExistingSubpath,
} from './planar-road-graph-state-add-path.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';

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

export function segmentsProperlyCross2D(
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

export const ROAD_GRID_SIZE = 64;

export class PlanarRoadGraphState {
  readonly edges = new Set<string>();
  readonly nodes = new Set<number>();
  readonly nearRoadNodeCount: Uint8Array;
  readonly dryHalfEdge: Int8Array;
  readonly nodeNeighbors = new Map<number, Set<number>>();
  readonly nodeNeighborDists = new Map<number, Array<{ to: number; dist: number }>>();
  readonly segments: Array<{ u: number; v: number; ax: number; ay: number; bx: number; by: number }> = [];
  readonly segBuckets: number[][];
  private readonly minNx: number;
  private readonly minNy: number;
  private readonly invSpanNx: number;
  private readonly invSpanNy: number;
  segSeenTick = new Int32Array(256);
  checkTick = 0;

  constructor(
    readonly state: WorldState,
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

  bucketCoordX(nx: number): number {
    const bx = Math.floor((nx - this.minNx) * this.invSpanNx);
    return bx < 0 ? 0 : bx >= ROAD_GRID_SIZE ? ROAD_GRID_SIZE - 1 : bx;
  }

  bucketCoordY(ny: number): number {
    const by = Math.floor((ny - this.minNy) * this.invSpanNy);
    return by < 0 ? 0 : by >= ROAD_GRID_SIZE ? ROAD_GRID_SIZE - 1 : by;
  }

  addPath(cellPath: ReadonlyArray<number>): void {
    return planarRoadGraphStateAddPath(this, cellPath);
  }

  /** `edges` again, as `low * cellCount + high`, for the crossing check (no key to build). Kept with `edges` in addPath. */
  readonly edgeNumbers = new Set<number>();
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
    return planarRoadGraphStateCrossesExisting(this, u, v);
  }

  findShortExistingSubpath(startC: number, goalC: number, maxHops: number): number[] | null {
    return planarRoadGraphStateFindShortExistingSubpath(this, startC, goalC, maxHops);
  }

  hasShortExistingHopPath(startC: number, goalC: number, maxHops: number): boolean {
    return this.findShortExistingSubpath(startC, goalC, maxHops) !== null;
  }

  collapseShortBypassChords(
    cellPath: ReadonlyArray<number>,
    settlementCells: ReadonlySet<number>,
  ): number[] {
    return planarRoadGraphStateCollapseShortBypassChords(this, cellPath, settlementCells);
  }
}
