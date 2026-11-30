// `LandNetwork`, `CellUnion`, `urquhartDistances`, `buildTrailWeb`.
import { haversineMeters, lonLatToMercatorNormalized } from '../det-geo.js';
import { MinHeap } from '../min-heap.js';
import {
  computeDelaunayAndUrquhartEdges,
  computeDryLandComponents,
  createRouteSearchScratch,
  findMeshPath,
  getRouteSpatialCache,
  PlanarRoadGraphState,
  roadEdgeKey,
  type RouteSearchScratch,
  type SettlementEdge,
} from '../road-graph.js';
import {
  DELAUNAY_DETOUR_RATIO,
  EdgeSurfaces,
  type LandLink,
  type RoadSurface,
  TRAIL_REUSE_FACTOR,
  trailCostPerMeter,
} from './edge-surfaces.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

export interface LandNetwork {
  roadGraph: PlanarRoadGraphState;
  links: LandLink[];
  /** key = roadEdgeKey(u, v) */
  surfaceOfEdge: Map<string, RoadSurface>;
  pinnedEdges: Set<string>;
  /** Ids of links that could not avoid ice and summit cells and were pathed at finite cost (phase 2). */
  icePhase2LinkIds: number[];
}

/** Union-find over mesh cells, tracking which cells the road network has joined. */
export class CellUnion {
  private readonly parent: Int32Array;
  constructor(n: number) {
    this.parent = new Int32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(c: number): number {
    let r = c;
    while (this.parent[r] !== r) r = this.parent[r]!;
    while (this.parent[c] !== r) {
      const next = this.parent[c]!;
      this.parent[c] = r;
      c = next;
    }
    return r;
  }
  union(a: number, b: number): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (ra < rb) this.parent[rb] = ra;
    else this.parent[ra] = rb;
  }
}

/** Shortest Urquhart-graph distance (haversine-weighted) between every pair that needs it. */
function urquhartDistances(
  nodes: readonly Settlement[],
  urquhart: readonly SettlementEdge[],
): (fromId: number, toId: number) => number {
  const index = new Map<number, number>();
  nodes.forEach((s, i) => index.set(s.id, i));
  const adj: Array<Array<{ to: number; dist: number }>> = nodes.map(() => []);
  for (const e of urquhart) {
    const a = index.get(e.a.id)!;
    const b = index.get(e.b.id)!;
    adj[a]!.push({ to: b, dist: e.dist });
    adj[b]!.push({ to: a, dist: e.dist });
  }
  const rows = new Map<number, Float64Array>();
  return (fromId, toId) => {
    const from = index.get(fromId)!;
    let row = rows.get(from);
    if (!row) {
      row = new Float64Array(nodes.length).fill(Infinity);
      row[from] = 0;
      const heap = new MinHeap();
      heap.push(from, 0);
      while (heap.size > 0) {
        const { id, key } = heap.pop()!;
        if (key > row[id]!) continue;
        for (const { to, dist } of adj[id]!) {
          const d = key + dist;
          if (d < row[to]!) {
            row[to] = d;
            heap.push(to, d);
          }
        }
      }
      rows.set(from, row);
    }
    return row[index.get(toId)!]!;
  };
}

/** Seeds pinned land routes at their surface, then builds the trail web per landmass (§6.4). */
export function buildTrailWeb(state: WorldState, riverThreshold: number): LandNetwork {
  const { mesh, meta } = state;
  const settlements = state.settlements;

  const settlementByCell = new Map<number, Settlement>();
  for (const s of settlements) {
    if (!settlementByCell.has(s.cellId)) settlementByCell.set(s.cellId, s);
  }
  const nodeNx = new Float64Array(mesh.cellCount);
  const nodeNy = new Float64Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const s = settlementByCell.get(c);
    const [nx, ny] = s
      ? lonLatToMercatorNormalized(s.lon, s.lat)
      : lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
    nodeNx[c] = nx;
    nodeNy[c] = ny;
  }

  const roadGraph = new PlanarRoadGraphState(state, nodeNx, nodeNy);
  const links: LandLink[] = [];
  const surfaceOfEdge = new EdgeSurfaces(state.mesh);
  const pinnedEdges = new Set<string>();
  const icePhase2LinkIds: number[] = [];
  const joined = new CellUnion(mesh.cellCount);

  // A pinned route may hop between cells that are not mesh neighbours (hand-made routes); such a
  // hop has no half-edge to cost, so only its mesh steps join the network.
  const isMeshStep = (u: number, v: number): boolean => {
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      if (mesh.cellNeighborIds[i] === v) return true;
    }
    return false;
  };
  for (const r of state.routes) {
    if (!r.pinned || r.medium !== 'land') continue;
    const cellPath = Array.from(r.cellPath);
    const surface: RoadSurface = r.surface ?? 'trail';
    for (let i = 0; i < cellPath.length - 1; i++) {
      const u = cellPath[i]!;
      const v = cellPath[i + 1]!;
      if (u === v || !isMeshStep(u, v)) continue;
      roadGraph.addPath([u, v]);
      const key = roadEdgeKey(u, v);
      surfaceOfEdge.set(key, surface);
      pinnedEdges.add(key);
      joined.union(u, v);
    }
  }

  const scratch: RouteSearchScratch = createRouteSearchScratch(mesh.cellCount);

  const spatial = getRouteSpatialCache(state);
  const pathTrail = (from: Settlement, to: Settlement, forbidIceAndSummits: boolean) => {
    const context = { roadGraph, goalCell: to.cellId, forbidIceAndSummits };
    return findMeshPath(
      state,
      from.cellId,
      to.cellId,
      roadGraph,
      (u, v, i) =>
        trailCostPerMeter(state, u, v, i, riverThreshold, context) * spatial.halfEdgeDistMeters[i]!,
      { minCostPerMeter: TRAIL_REUSE_FACTOR, scratch },
    );
  };

  // Phase 1 keeps off ice and summit cells; phase 2 (finite costs) runs only when no such path
  // exists in the network, whether terrain or the no-crossing rule is what blocks phase 1.
  const tryLink = (from: Settlement, to: Settlement): boolean => {
    let found = pathTrail(from, to, true);
    if (!found) {
      found = pathTrail(from, to, false);
      if (!found) return false;
      icePhase2LinkIds.push(links.length);
    }
    roadGraph.addPath(found.path);
    for (let i = 0; i < found.path.length - 1; i++) {
      const u = found.path[i]!;
      const v = found.path[i + 1]!;
      const key = roadEdgeKey(u, v);
      if (!surfaceOfEdge.has(key)) surfaceOfEdge.set(key, 'trail');
      joined.union(u, v);
    }
    links.push({ id: links.length, fromSettlementId: from.id, toSettlementId: to.id, cells: found.path });
    return true;
  };

  // One node per occupied dry cell (lowest settlement id), grouped by landmass.
  const landComp = computeDryLandComponents(state);
  const nodesByComp = new Map<number, Settlement[]>();
  const nodeCells = new Set<number>();
  for (const s of [...settlements].sort((a, b) => a.id - b.id)) {
    const comp = landComp[s.cellId]!;
    if (comp < 0 || nodeCells.has(s.cellId)) continue;
    nodeCells.add(s.cellId);
    const list = nodesByComp.get(comp) ?? [];
    list.push(s);
    nodesByComp.set(comp, list);
  }

  const comps = [...nodesByComp.keys()].sort((a, b) => a - b);
  for (const comp of comps) {
    const nodes = nodesByComp.get(comp)!;
    if (nodes.length < 2) continue;

    // Candidate edges, decided before any pathing.
    const { urquhart, delaunay } = computeDelaunayAndUrquhartEdges(nodes, meta.planetRadiusMeters);
    const urquhartKeys = new Set(urquhart.map((e) => `${e.a.id}:${e.b.id}`));
    const urqDist = urquhartDistances(nodes, urquhart);
    const candidates: SettlementEdge[] = [...urquhart];
    for (const e of delaunay) {
      if (urquhartKeys.has(`${e.a.id}:${e.b.id}`)) continue;
      if (urqDist(e.a.id, e.b.id) > DELAUNAY_DETOUR_RATIO * e.dist) candidates.push(e);
    }
    candidates.sort((x, y) => x.dist - y.dist || x.a.id - y.a.id || x.b.id - y.b.id);
    for (const e of candidates) tryLink(e.a, e.b);

    // Connectivity fallback: a settlement off the web (outside the component holding the most
    // settlements) tries its nearest settlements in other components, in distance order, until one
    // connects. Passes repeat until the landmass is whole or a pass merges nothing.
    const webRoot = (): number => {
      const counts = new Map<number, number>();
      for (const s of nodes) {
        const r = joined.find(s.cellId);
        counts.set(r, (counts.get(r) ?? 0) + 1);
      }
      let best = -1;
      let bestCount = 0;
      for (const s of nodes) {
        const r = joined.find(s.cellId);
        const n = counts.get(r)!;
        if (n > bestCount) {
          best = r;
          bestCount = n;
        }
      }
      return bestCount === nodes.length ? -1 : best;
    };
    let merged = true;
    while (merged) {
      merged = false;
      for (const s of nodes) {
        const root = webRoot();
        if (root === -1) break;
        if (joined.find(s.cellId) === root) continue;
        const others = nodes
          .filter((t) => t.id !== s.id)
          .map((t) => ({ t, d: haversineMeters(s.lon, s.lat, t.lon, t.lat, meta.planetRadiusMeters) }))
          .sort((x, y) => x.d - y.d || x.t.id - y.t.id);
        for (const { t } of others) {
          if (joined.find(t.cellId) === joined.find(s.cellId)) continue;
          if (tryLink(s, t)) {
            merged = true;
            break;
          }
        }
      }
    }
  }

  return { roadGraph, links, surfaceOfEdge, pinnedEdges, icePhase2LinkIds };
}
