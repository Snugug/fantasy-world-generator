// `findUpgradeLine`, `edgeKeysByCells`, `edgeKeysOf`, `EdgeUsers`, `buildEdgeUsers`, `moveLink` and what goes with them.
import {
  MODE_COST_PER_TONNE_KM,
  type SettlementGoods,
  type TrafficByClass,
  type UpgradeCandidate,
  type UpgradeDecision,
} from '../economy-trade.js';
import {
  BUILD_COST_PER_KM,
  buildCost,
  EdgeSurfaces,
  type LandLink,
  type LandNetwork,
  roadEffectiveKm,
  type RoadSurface,
} from '../land-network.js';
import { findMeshPath, halfEdgeIndex, roadEdgeKey } from '../road-graph.js';
import {
  linkCurrentCost,
  perTonneCost,
  REUSE_TRAVEL_SHARE,
  scratchFor,
  SETTLEMENT_PULL_SHARE,
  SURFACE_RANK,
  surfaceChangesPerTonne,
  UPGRADE_SEARCH_BOUND_RATIO,
} from './build-transport.js';
import type { PostRoadPair } from './reroute-onto-existing-road.js';
import {
  chargeBuildCost,
  endPolities,
  endsJoinedByRoad,
  linkIsAtLeast,
  networkPerTonne,
  throughTownsOnTheWay,
} from './through-towns-on-the-way.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * §6.6 step 2, whole link. Finds the line between the link's two end cells that minimises yearly
 * build cost + weightedTonnes × travel cost when every edge of it ends up at `tier` or better: an edge
 * already at `tier` or better is travelled as it is, every other edge is built at `tier` (Infinity
 * where `buildCost` is, or where a pinned edge below `tier` would have to change). There is no
 * "leave it as it is" option, so an upgrade never leaves a stretch of the link below `tier`.
 *
 * Unless `force` is set, only lines whose build + travel cost is at most the link's current cost
 * (status quo) are searched: no other line can pay, since surface changes only add to it. Returns
 * null when the link is already at `tier` throughout or no such line exists. The candidate's
 * `builtEdges` are the line's edges below `tier`, each charged by `chargeBuildCost`.
 */
export function findUpgradeLine(
  state: WorldState,
  net: LandNetwork,
  link: LandLink,
  tier: 'unpaved-road' | 'paved-road',
  weightedTonnes: number,
  riverThreshold: number,
  force = false,
): { cells: number[]; builtEdges: Array<[number, number]>; candidate: UpgradeCandidate } | null {
  const start = link.cells[0];
  const goal = link.cells[link.cells.length - 1];
  if (start === undefined || goal === undefined || start === goal) return null;
  const W = Math.max(0, weightedTonnes);
  if (!(W > 0) && !force) return null;
  if (linkIsAtLeast(net, link, tier)) return null;
  // Rule 1 (fix round 1): the ends are already joined by road of this tier within a modest detour.
  if (endsJoinedByRoad(state, net, link, tier)) return null;

  /** Build cost (0 when already at `tier` or better) and per-tonne travel cost of an edge on the upgraded line. */
  const onLine = (
    u: number,
    v: number,
    i: number,
  ): { existing: boolean; build: number; searchBuild: number; perTonne: number; surface: RoadSurface } => {
    const surfaces = net.surfaceOfEdge;
    const surface = surfaces instanceof EdgeSurfaces ? surfaces.ofStep(u, v, i) : surfaces.get(roadEdgeKey(u, v));
    if (surface !== undefined && SURFACE_RANK[surface] >= SURFACE_RANK[tier]) {
      return { existing: true, build: 0, searchBuild: 0, perTonne: perTonneCost(state, u, v, i, surface, () => 1), surface };
    }
    if (net.pinnedEdges.size > 0 && net.pinnedEdges.has(roadEdgeKey(u, v))) {
      return { existing: false, build: Infinity, searchBuild: Infinity, perTonne: Infinity, surface: surface ?? 'trail' };
    }
    // An existing road below `tier`: the decision pays the full build cost, but the search counts
    // only what the higher tier adds, so a line follows the old road rather than running beside it
    // (fix round 1, rule 2).
    const onRoad = surface !== undefined && surface !== 'trail';
    const full = buildCost(state, u, v, i, tier, riverThreshold);
    return {
      existing: onRoad,
      build: full,
      searchBuild: onRoad ? Math.max(0, full - buildCost(state, u, v, i, surface, riverThreshold)) : full,
      perTonne: perTonneCost(state, u, v, i, tier, () => 1),
      surface: tier,
    };
  };

  // Lower bound per km of any edge: travel on the cheapest surface at `tier` or better that exists,
  // or building at `tier` on flat open ground (road effective length is never below plain length).
  let cheapestPerKm = BUILD_COST_PER_KM[tier] + W * MODE_COST_PER_TONNE_KM[tier];
  for (const s of net.surfaceOfEdge.values()) {
    if (SURFACE_RANK[s] >= SURFACE_RANK[tier]) cheapestPerKm = Math.min(cheapestPerKm, W * MODE_COST_PER_TONNE_KM[s]);
    if (s === 'paved-road') break;
  }

  const current = linkCurrentCost(state, net, link, riverThreshold);
  // Traffic can already take the cheapest way between the ends over the network, not only the link.
  const statusQuo =
    W * Math.min(current.perTonne, networkPerTonne(state, net, start, goal, riverThreshold, current.perTonne));
  // Not cached: rescale and rotate remap a state's cells in place.
  const isSettlementCell = new Uint8Array(state.mesh.cellCount);
  for (let sIdx = 0; sIdx < state.settlements.length; sIdx++) {
    isSettlementCell[state.settlements[sIdx]!.cellId] = 1;
  }
  const surfacesMap = net.surfaceOfEdge;
  const fastSurfaces = surfacesMap instanceof EdgeSurfaces ? surfacesMap : null;
  const hasPinned = net.pinnedEdges.size > 0;
  const tierRank = SURFACE_RANK[tier];
  const tierModeCost = MODE_COST_PER_TONNE_KM[tier];
  const found = findMeshPath(
    state,
    start,
    goal,
    net.roadGraph,
    (u, v, i) => {
      const surface = fastSurfaces ? fastSurfaces.ofStep(u, v, i) : surfacesMap.get(roadEdgeKey(u, v));
      let cost: number;
      if (surface !== undefined && surface !== 'trail' && SURFACE_RANK[surface] >= tierRank) {
        const perTonne = roadEffectiveKm(state, u, v, i, surface) * MODE_COST_PER_TONNE_KM[surface];
        cost = W * perTonne * REUSE_TRAVEL_SHARE;
      } else if (hasPinned && net.pinnedEdges.has(roadEdgeKey(u, v))) {
        return Infinity;
      } else {
        const onRoad = surface !== undefined && surface !== 'trail';
        const full = buildCost(state, u, v, i, tier, riverThreshold);
        const searchBuild = onRoad ? Math.max(0, full - buildCost(state, u, v, i, surface, riverThreshold)) : full;
        const perTonne = roadEffectiveKm(state, u, v, i, tier) * tierModeCost;
        cost = searchBuild + W * perTonne * (onRoad ? REUSE_TRAVEL_SHARE : 1);
      }
      return v !== goal && isSettlementCell[v] === 1 ? cost * SETTLEMENT_PULL_SHARE : cost;
    },
    {
      minCostPerMeter: (cheapestPerKm * REUSE_TRAVEL_SHARE * SETTLEMENT_PULL_SHARE) / 1000,
      maxRawMeters: UPGRADE_SEARCH_BOUND_RATIO * current.lengthKm * 1000,
      maxCost: force ? Infinity : statusQuo * (1 + 1e-9),
      scratch: scratchFor(state),
    },
  );
  if (!found) return null;
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const path = throughTownsOnTheWay(
    state,
    net,
    found.path,
    settlementCells,
    (u, v, i) => Number.isFinite(onLine(u, v, i).build),
    () => tier,
  ).path;

  const ends = endPolities(state, link);
  const builtEdges: Array<[number, number]> = [];
  const buildCostByPolity = new Map<number, number>();
  const surfaces: RoadSurface[] = [];
  let travel = 0;
  for (let k = 0; k < path.length - 1; k++) {
    const u = path[k]!;
    const v = path[k + 1]!;
    const e = onLine(u, v, halfEdgeIndex(state, u, v));
    travel += W * e.perTonne;
    surfaces.push(e.surface);
    const existing = net.surfaceOfEdge.get(roadEdgeKey(u, v));
    if (existing !== undefined && SURFACE_RANK[existing] >= SURFACE_RANK[tier]) continue;
    builtEdges.push([u, v]);
    chargeBuildCost(buildCostByPolity, state.cells.polityId[v]!, ends, e.build);
  }
  travel += W * surfaceChangesPerTonne(surfaces);

  return {
    cells: path,
    builtEdges,
    candidate: {
      linkId: link.id,
      tier,
      statusQuoCost: statusQuo,
      newTravelCost: travel,
      buildCostByPolity,
      builtEdges,
      endPolityIds: [...new Set(ends.filter((p) => p !== 0))].sort((x, y) => x - y),
    },
  };
}

/**
 * Road keeps its surface only while a link that needs it uses it: each edge in `keys` falls to the best
 * of the lowest surfaces of the links whose lines use it (trail when none does), never rising. A
 * shared stretch carries the best tier of the links using it, and nothing more.
 */
/** The edge keys along a link's cells. A link's `cells` array is replaced, never changed in place, so they are kept per array. */
const edgeKeysByCells = new WeakMap<readonly number[], string[]>();

export function edgeKeysOf(cells: readonly number[]): string[] {
  let keys = edgeKeysByCells.get(cells);
  if (!keys) {
    keys = [];
    for (let k = 0; k < cells.length - 1; k++) keys.push(roadEdgeKey(cells[k]!, cells[k + 1]!));
    edgeKeysByCells.set(cells, keys);
  }
  return keys;
}

/** The links that use each edge (by link id), kept up by the callers that move links. */
export interface EdgeUsers {
  usersOf: Map<string, Set<number>>;
  linkById: Map<number, LandLink>;
}

export function buildEdgeUsers(net: LandNetwork): EdgeUsers {
  const usersOf = new Map<string, Set<number>>();
  for (const l of net.links) {
    for (const key of edgeKeysOf(l.cells)) (usersOf.get(key) ?? usersOf.set(key, new Set()).get(key)!).add(l.id);
  }
  return { usersOf, linkById: new Map(net.links.map((l) => [l.id, l])) };
}

/** Gives `link` new cells, keeping `users` in step. */
export function moveLink(users: EdgeUsers, link: LandLink, cells: number[]): void {
  for (const key of edgeKeysOf(link.cells)) {
    const set = users.usersOf.get(key);
    if (set) {
      set.delete(link.id);
      if (set.size === 0) users.usersOf.delete(key);
    }
  }
  link.cells = cells;
  for (const key of edgeKeysOf(cells)) (users.usersOf.get(key) ?? users.usersOf.set(key, new Set()).get(key)!).add(link.id);
}

export function settleSurfaces(net: LandNetwork, keys: Iterable<string>, users?: EdgeUsers): void {
  const wanted = new Map<string, number>();
  for (const key of keys) if (!net.pinnedEdges.has(key)) wanted.set(key, 0);
  if (wanted.size === 0) return;
  // Only links that use one of the edges count: with `users` they are looked up, else every link is read.
  let touching: Iterable<LandLink> = net.links;
  if (users) {
    const ids = new Set<number>();
    for (const key of wanted.keys()) for (const id of users.usersOf.get(key) ?? []) ids.add(id);
    const list: LandLink[] = [];
    for (const id of ids) list.push(users.linkById.get(id)!);
    touching = list;
  }
  for (const link of touching) {
    const linkKeys = edgeKeysOf(link.cells);
    let lowest = 2;
    let touches = false;
    for (let k = 0; k < linkKeys.length; k++) {
      const key = linkKeys[k]!;
      lowest = Math.min(lowest, SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail']);
      if (wanted.has(key)) touches = true;
    }
    if (!touches) continue;
    for (let k = 0; k < linkKeys.length; k++) {
      const key = linkKeys[k]!;
      if (wanted.has(key) && lowest > wanted.get(key)!) wanted.set(key, lowest);
    }
  }
  const RANKED: RoadSurface[] = ['trail', 'unpaved-road', 'paved-road'];
  for (const [key, rank] of wanted) {
    if (SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail'] > rank) net.surfaceOfEdge.set(key, RANKED[rank]!);
  }
}

/**
 * §6.6 steps 3–4: add the line, raise every edge of it below `tier` to `tier` (pinned edges never
 * change; a line never holds a pinned edge below `tier`), and move the link onto it. Road on the old
 * line falls back to what the links still using it need (`settleSurfaces`).
 */
export function applyUpgradeLine(
  net: LandNetwork,
  link: LandLink,
  line: { cells: number[] },
  tier: 'unpaved-road' | 'paved-road',
): void {
  net.roadGraph.addPath(line.cells);
  for (let k = 0; k < line.cells.length - 1; k++) {
    const key = roadEdgeKey(line.cells[k]!, line.cells[k + 1]!);
    if (net.pinnedEdges.has(key)) continue;
    if (SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail'] < SURFACE_RANK[tier]) net.surfaceOfEdge.set(key, tier);
  }
  const old = link.cells;
  link.cells = line.cells.slice();
  // Road a reroute leaves behind gets upkeep only from links that still need it (build costs are
  // yearly build + upkeep), so it never stands beside its replacement.
  settleSurfaces(net, old.slice(1).map((c, k) => roadEdgeKey(old[k]!, c)));
}

// ---------------------------------------------------------------------------
// The three-pass loop
// ---------------------------------------------------------------------------

/**
 * `population` and `prosperity` come from the last pass's post-cart assignment (the one the paved
 * step also uses); `throughput`, `edgeTraffic` and `laneTraffic` come from the final assignment
 * over the final surfaces, so `throughput` can differ slightly from what grew `population`.
 */
export interface RoadEconomyResult {
  net: LandNetwork;
  population: Map<number, number>;
  prosperity: Map<number, number>;
  goods: Map<number, SettlementGoods>;
  throughput: Map<number, number>;
  /** key = roadEdgeKey(u, v); every mesh edge of a contracted chain carries the chain's traffic. */
  edgeTraffic: Map<string, TrafficByClass>;
  /** key = `${mode}:${lowSettlementId}-${highSettlementId}` */
  laneTraffic: Map<string, TrafficByClass>;
  decisions: UpgradeDecision[];
  /** The post-road step after the passes (rework E): one entry per bordering capital pair it looked at. */
  postRoads: PostRoadPair[];
  /** Number of upgrade line searches run in each pass. */
  searchesPerPass: number[];
}
