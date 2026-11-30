// `toTransportGraph`, `endPolities`, `chargeBuildCost`, `linkIsAtLeast`, `roadPathKm`, `endsJoinedByRoad` and what goes with them.
import type { TransportGraph } from '../economy-trade.js';
import type { LandLink, LandNetwork, RoadSurface } from '../land-network.js';
import { MinHeap } from '../min-heap.js';
import { getRouteSpatialCache, halfEdgeIndex, hasDryCellCrossing, isDryLandCell, riverThresholdFor, roadEdgeKey } from '../road-graph.js';
import {
  buildTransport,
  perTonneCost,
  REDUNDANT_DETOUR_RATIO,
  SURFACE_RANK,
  surfaceChange,
  surfaceOf,
  trailTerrainFactor,
  type WaterLane,
} from './build-transport.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Contract the land network (chains between settlements/junctions, split wherever surface changes)
 * plus water lanes into a TransportGraph. Also returns, per link, the edge ids along it.
 * A trail chain's lengthKm is its terrain-weighted length (km × trail terrain factor), so steep
 * trails cost more in demand and assignment; road chains use plain length.
 */
export function toTransportGraph(
  net: LandNetwork,
  state: WorldState,
  lanes: readonly WaterLane[],
  riverThreshold: number = riverThresholdFor(state),
): { graph: TransportGraph; edgesOfLink: Map<number, number[]> } {
  const { graph, edgesOfLink } = buildTransport(net, state, lanes, riverThreshold);
  return { graph, edgesOfLink };
}

// ---------------------------------------------------------------------------
// Upgrade line search (§6.6 step 2): the whole link
// ---------------------------------------------------------------------------

/** Settlement polity ids at the two ends of a link (0 when a settlement is missing or unclaimed). */
export function endPolities(state: WorldState, link: LandLink): [number, number] {
  let a = 0;
  let b = 0;
  for (const s of state.settlements) {
    if (s.id === link.fromSettlementId) a = s.polityId;
    if (s.id === link.toSettlementId) b = s.polityId;
  }
  return [a, b];
}

/**
 * Who pays for building edge u→v of a link whose end settlements belong to `ends`: the polity holding
 * `v`; on land no polity holds (polityId 0), the polities of the two end settlements, split evenly
 * (all to one when the other end is unclaimed or the same polity; to polity 0 when both are).
 */
export function chargeBuildCost(
  byPolity: Map<number, number>,
  holder: number,
  ends: readonly [number, number],
  cost: number,
): void {
  const add = (id: number, v: number) => byPolity.set(id, (byPolity.get(id) ?? 0) + v);
  if (holder !== 0) {
    add(holder, cost);
    return;
  }
  const payers = [...new Set(ends.filter((p) => p !== 0))].sort((x, y) => x - y);
  if (payers.length === 0) add(0, cost);
  else for (const p of payers) add(p, cost / payers.length);
}

/** True when every edge of the link's current line is at `tier` or better. */
export function linkIsAtLeast(net: LandNetwork, link: LandLink, tier: RoadSurface): boolean {
  for (let k = 0; k < link.cells.length - 1; k++) {
    if (SURFACE_RANK[surfaceOf(net, link.cells[k]!, link.cells[k + 1]!)] < SURFACE_RANK[tier]) return false;
  }
  return true;
}

/**
 * Length (km) of the shortest path between cells a and b over network edges at `tier` or better, or
 * Infinity when there is none no longer than `maxKm`.
 */
function roadPathKm(state: WorldState, net: LandNetwork, a: number, b: number, tier: RoadSurface, maxKm: number): number {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const best = new Map<number, number>([[a, 0]]);
  const heap = new MinHeap();
  heap.push(a, 0);
  while (heap.size > 0) {
    const { id: c, key } = heap.pop()!;
    if (key > best.get(c)!) continue;
    if (c === b) return key;
    for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
      if (SURFACE_RANK[surfaceOf(net, c, nb)] < SURFACE_RANK[tier]) continue;
      const d = key + dist[halfEdgeIndex(state, c, nb)]! / 1000;
      if (d > maxKm || d >= (best.get(nb) ?? Infinity)) continue;
      best.set(nb, d);
      heap.push(nb, d);
    }
  }
  return Infinity;
}

/**
 * True when the link's two ends are joined by road at `tier` or better no longer than
 * REDUNDANT_DETOUR_RATIO times the link's current line: building the link at `tier` would duplicate it.
 */
export function endsJoinedByRoad(state: WorldState, net: LandNetwork, link: LandLink, tier: RoadSurface): boolean {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  let km = 0;
  for (let k = 0; k < link.cells.length - 1; k++) km += dist[halfEdgeIndex(state, link.cells[k]!, link.cells[k + 1]!)]! / 1000;
  const a = link.cells[0]!;
  const b = link.cells[link.cells.length - 1]!;
  return Number.isFinite(roadPathKm(state, net, a, b, tier, REDUNDANT_DETOUR_RATIO * km * (1 + 1e-12)));
}

/**
 * Cheapest per-tonne cost between cells a and b over the network as it stands (any edges, their
 * current surfaces, break of load at surface changes), or Infinity above `bound`. The traffic on a
 * link can always take this path instead, so it is the link's true status quo.
 */
export function networkPerTonne(
  state: WorldState,
  net: LandNetwork,
  a: number,
  b: number,
  riverThreshold: number,
  bound: number,
): number {
  // State = cell * 3 + rank of the surface arrived on; the start has no surface yet (any is free).
  const best = new Map<number, number>();
  const heap = new MinHeap();
  for (let r = 0; r < 3; r++) {
    best.set(a * 3 + r, 0);
    heap.push(a * 3 + r, 0);
  }
  const RANKED: RoadSurface[] = ['trail', 'unpaved-road', 'paved-road'];
  while (heap.size > 0) {
    const { id, key } = heap.pop()!;
    if (key > best.get(id)!) continue;
    const c = (id / 3) | 0;
    const rank = id - c * 3;
    if (c === b) return key;
    for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
      const surface = surfaceOf(net, c, nb);
      const i = halfEdgeIndex(state, c, nb);
      const step =
        perTonneCost(state, c, nb, i, surface, () => trailTerrainFactor(state, net, c, nb, i, riverThreshold, b)) +
        (c === a ? 0 : surfaceChange(RANKED[rank]!, surface));
      const d = key + step;
      const next = nb * 3 + SURFACE_RANK[surface];
      if (d > bound || d >= (best.get(next) ?? Infinity)) continue;
      best.set(next, d);
      heap.push(next, d);
    }
  }
  return Infinity;
}

/** Mesh half-edge index from u to v, or -1 when they are not neighbours. */
export function meshStep(state: WorldState, u: number, v: number): number {
  const { mesh } = state;
  for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
    if (mesh.cellNeighborIds[i] === v) return i;
  }
  return -1;
}

/**
 * Fix round 1, rule 2: a line that passes next to a settlement cell without entering it is bent
 * through it. For each settlement off the line (in cell order), the stretch of line around the cells
 * next to it, widened by up to three steps, is replaced by legs of at most three steps into and out of
 * the settlement's cell, smallest window first. `windowTier` gives the tier of the stretch being
 * replaced (null: leave it); every new step must be a dry mesh step that `buildable` allows at that
 * tier and that crosses no existing road, and is returned in `raised` with the tier. Ends never move.
 */
export function throughTownsOnTheWay(
  state: WorldState,
  net: LandNetwork,
  path: readonly number[],
  settlementCells: ReadonlySet<number>,
  buildable: (u: number, v: number, i: number, tier: RoadSurface) => boolean,
  windowTier: (p: readonly number[], a: number, b: number) => RoadSurface | null,
): { path: number[]; raised: Map<string, RoadSurface> } {
  const { mesh } = state;
  let p = path.slice();
  const raised = new Map<string, RoadSurface>();
  let tier: RoadSurface = 'trail';
  const ok = (u: number, v: number): boolean => {
    const i = meshStep(state, u, v);
    if (i < 0 || !isDryLandCell(state, v)) return false;
    if (net.roadGraph.edges.has(roadEdgeKey(u, v))) return buildable(u, v, i, tier);
    if (!hasDryCellCrossing(state, u, v, new Map())) return false;
    return !net.roadGraph.wouldCrossExisting(u, v) && buildable(u, v, i, tier);
  };
  const near = new Set<number>();
  for (const c of p) {
    for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (settlementCells.has(nb)) near.add(nb);
    }
  }
  /** Shortest mesh path of at most three steps from `from` to `to` over allowed steps, avoiding `avoid` and other towns. */
  const leg = (from: number, to: number, avoid: ReadonlySet<number>): number[] | null => {
    let frontier: number[][] = [[from]];
    const seen = new Set<number>([from]);
    for (let depth = 0; depth < 3; depth++) {
      const next: number[][] = [];
      for (const route of frontier) {
        const c = route[route.length - 1]!;
        for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
          const x = mesh.cellNeighborIds[i]!;
          if (x === to) {
            if (ok(c, to)) return [...route, to];
            continue;
          }
          if (seen.has(x) || avoid.has(x) || settlementCells.has(x) || !ok(c, x)) continue;
          seen.add(x);
          next.push([...route, x]);
        }
      }
      frontier = next;
    }
    return null;
  };
  for (const town of [...near].sort((a, b) => a - b)) {
    if (p.includes(town)) continue;
    const adjacent: number[] = [];
    p.forEach((c, k) => {
      if (meshStep(state, c, town) >= 0) adjacent.push(k);
    });
    if (adjacent.length === 0) continue;
    const first = adjacent[0]!;
    const last = adjacent[adjacent.length - 1]!;
    // Smallest window [a, b] around the town's neighbours on the line that can be rerouted through it.
    let done = false;
    for (let widen = 0; widen <= 3 && !done; widen++) {
      for (let da = 0; da <= widen && !done; da++) {
        const a = first - da;
        const b = last + (widen - da);
        if (a < 0 || b > p.length - 1 || a === b) continue;
        const t = windowTier(p, a, b);
        if (t === null) continue;
        tier = t;
        const avoid = new Set(p);
        const inLeg = leg(p[a]!, town, avoid);
        if (!inLeg) continue;
        for (const c of inLeg) avoid.add(c);
        const outLeg = leg(town, p[b]!, avoid);
        if (!outLeg) continue;
        const legCells = [...inLeg, ...outLeg.slice(1)];
        for (let q = 0; q < legCells.length - 1; q++) raised.set(roadEdgeKey(legCells[q]!, legCells[q + 1]!), tier);
        p = [...p.slice(0, a), ...inLeg, ...outLeg.slice(1, -1), ...p.slice(b)];
        done = true;
      }
    }
  }
  return { path: p, raised };
}
