import { TRADE_GOOD_SPECS, TRADE_GOODS, type WorldState } from '@fantasy-maps/core';
import {
  BUILD_COST_PER_KM,
  TRAIL_REUSE_FACTOR,
  buildCost,
  roadEffectiveKm,
  trailCostPerMeter,
  type LandLink,
  type LandNetwork,
  type RoadSurface,
  EdgeSurfaces,
} from './land-network.js';
import {
  MODE_COST_PER_TONNE_KM,
  SURFACE_CHANGE_COST,
  assignTraffic,
  buildDemand,
  computeBasePopulations,
  computeProductionAndDemand,
  decideCartUpgrades,
  decidePavedUpgrades,
  pavingBudgets,
  settlementCostMatrices,
  TransportPaths,
  computeHinterlandScores,
  weightedTraffic,
  type AssignmentResult,
  type DemandPair,
  type EconSettlement,
  type GoodTonnes,
  type SettlementGoods,
  type TrafficByClass,
  type TransportEdge,
  type TransportGraph,
  type UpgradeCandidate,
  type UpgradeDecision,
} from './economy-trade.js';
import { MinHeap } from './min-heap.js';
import {
  computeDryLandComponents,
  createRouteSearchScratch,
  hasDryCellCrossing,
  isDryLandCell,
  findMeshPath,
  getRouteSpatialCache,
  halfEdgeIndex,
  riverThresholdFor,
  roadEdgeKey,
  type RouteSearchScratch,
} from './road-graph.js';

// ---------------------------------------------------------------------------
// Constants (Task 10 calibrates these)
// ---------------------------------------------------------------------------

/** Demand → assignment → cart upgrades → paved upgrades → growth, this many times (design §6.1). */
export const ECONOMY_PASSES = 3;
/**
 * Paving is a long-lived state investment made on established traffic: the paved step runs only from
 * this pass index on (ruling 14). Cart upgrades run in every pass.
 */
export const FIRST_PAVING_PASS = 1;
/** An upgrade search may wander at most this many times the link's current length. */
export const UPGRADE_SEARCH_BOUND_RATIO = 2.5;
/**
 * A link is not upgraded to a tier while its two ends are already joined by road of that tier or
 * better no longer than this times the link's own line: its traffic rides that road (fix round 1).
 * The same ratio decides when a stretch is given up for other road (`consolidateRedundantRoads`).
 * Tuned by looking at continents-2026: at 1.25 and 1.5 thin triangles of paved road (two lines two or
 * three cells apart, each to a different village) remained south of Dahlia; at 1.75 they are gone.
 */
export const REDUNDANT_DETOUR_RATIO = 1.75;
/**
 * In the upgrade line search (not in the decision), travel on existing road at the tier or better
 * counts at this share of its cost, so a line takes existing road whenever that is a detour of up to
 * 1 / REUSE_TRAVEL_SHARE (25%), before counting the build cost it also saves.
 */
export const REUSE_TRAVEL_SHARE = 0.8;
/**
 * In the upgrade line search (not in the decision), a step into a settlement cell on the way counts
 * at this share of its cost, so a line goes through a town it passes rather than skirting it by a cell.
 */
export const SETTLEMENT_PULL_SHARE = 0.8;
/** Population = base × (1 + min(TRADE_GROWTH_CAP, throughput / (base × TRADE_GROWTH_THROUGHPUT_PER_BASE))). */
export const TRADE_GROWTH_CAP = 0.9;
export const TRADE_GROWTH_THROUGHPUT_PER_BASE = 2;
/**
 * Prosperity follows income per head (ruling 15): clamp(MIN, MAX, BASE + RANGE × iph / (iph + HALF)),
 * iph = (Σ production[g] × GOOD_VALUE[valueToWeight(g)] + TRADE_MARGIN × throughput) / population.
 */
export const PROSPERITY_MIN = 0.18;
export const PROSPERITY_MAX = 0.98;
export const PROSPERITY_BASE = 0.3;
export const PROSPERITY_RANGE = 0.5;
export const PROSPERITY_HALF_INCOME_PER_HEAD = 1.5;
/** Value of a tonne produced, in bulk-tonne units, by value-to-weight class. */
export const GOOD_VALUE: Readonly<Record<'bulk' | 'medium' | 'high', number>> = { bulk: 1, medium: 4, high: 25 };
/** Income per tonne of throughput handled (carriage, brokerage, lodging), in bulk-tonne units. */
export const TRADE_MARGIN = 0.25;

/** Order of land surfaces, lowest first; upgrades only ever raise an edge's rank. */
export const SURFACE_RANK: Readonly<Record<RoadSurface, number>> = { trail: 0, 'unpaved-road': 1, 'paved-road': 2 };
const RAW_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'raw');

export interface WaterLane {
  fromSettlementId: number;
  toSettlementId: number;
  lengthKm: number;
  mode: 'river' | 'sea';
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Trail travel cost per metre stepping u → v relative to flat open ground (≥ 1). The flat value of
 * `trailCostPerMeter` is TRAIL_REUSE_FACTOR on an edge already in the road graph and 1 elsewhere, so
 * the ratio carries terrain only and is the same whether or not the edge is part of the network.
 */
function trailTerrainFactor(
  state: WorldState,
  net: LandNetwork,
  u: number,
  v: number,
  i: number,
  riverThreshold: number,
  goalCell: number,
  forbidIceAndSummits = false,
): number {
  const flat = net.roadGraph.edges.has(roadEdgeKey(u, v)) ? TRAIL_REUSE_FACTOR : 1;
  const context = { roadGraph: net.roadGraph, goalCell, forbidIceAndSummits };
  return trailCostPerMeter(state, u, v, i, riverThreshold, context) / flat;
}

/**
 * Per-tonne cost of one mesh edge at a surface: on a trail, km × trail terrain factor × mode cost; on
 * a road, the road's effective length (switchbacks plus rise and fall, `roadEffectiveKm`) × mode cost.
 */
function perTonneCost(
  state: WorldState,
  u: number,
  v: number,
  i: number,
  surface: RoadSurface,
  trailFactor: () => number,
): number {
  if (surface === 'trail') {
    return (getRouteSpatialCache(state).halfEdgeDistMeters[i]! / 1000) * MODE_COST_PER_TONNE_KM.trail * trailFactor();
  }
  return roadEffectiveKm(state, u, v, i, surface) * MODE_COST_PER_TONNE_KM[surface];
}

const surfaceOf = (net: LandNetwork, u: number, v: number): RoadSurface =>
  net.surfaceOfEdge.get(roadEdgeKey(u, v)) ?? 'trail';

const scratchByState = new WeakMap<WorldState, RouteSearchScratch>();
function scratchFor(state: WorldState): RouteSearchScratch {
  let s = scratchByState.get(state);
  if (!s) {
    s = createRouteSearchScratch(state.mesh.cellCount);
    scratchByState.set(state, s);
  }
  return s;
}

/** Per-tonne break-of-load cost between two consecutive land surfaces (0 when equal). */
function surfaceChange(a: RoadSurface, b: RoadSurface): number {
  if (a === b) return 0;
  return a === 'trail' || b === 'trail' ? SURFACE_CHANGE_COST.trailRoad : SURFACE_CHANGE_COST.cartPaved;
}

/** Per-tonne break-of-load cost of every surface change along a run of edge surfaces (ruling 13a). */
export function surfaceChangesPerTonne(surfaces: readonly RoadSurface[]): number {
  let sum = 0;
  for (let k = 1; k < surfaces.length; k++) sum += surfaceChange(surfaces[k - 1]!, surfaces[k]!);
  return sum;
}

/**
 * Length (km) and per-tonne travel cost of a link along its current cells and surfaces; `perTonne`
 * includes the break-of-load cost of each surface change within the link.
 */
function linkCurrentCost(
  state: WorldState,
  net: LandNetwork,
  link: LandLink,
  riverThreshold: number,
): { lengthKm: number; perTonne: number } {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const goal = link.cells[link.cells.length - 1]!;
  let lengthKm = 0;
  let perTonne = 0;
  const surfaces: RoadSurface[] = [];
  for (let k = 0; k < link.cells.length - 1; k++) {
    const u = link.cells[k]!;
    const v = link.cells[k + 1]!;
    const i = halfEdgeIndex(state, u, v);
    const km = dist[i]! / 1000;
    const surface = surfaceOf(net, u, v);
    surfaces.push(surface);
    lengthKm += km;
    perTonne += perTonneCost(state, u, v, i, surface, () => trailTerrainFactor(state, net, u, v, i, riverThreshold, goal));
  }
  return { lengthKm, perTonne: perTonne + surfaceChangesPerTonne(surfaces) };
}

// ---------------------------------------------------------------------------
// Transport graph
// ---------------------------------------------------------------------------

interface TransportBuild {
  graph: TransportGraph;
  edgesOfLink: Map<number, number[]>;
  /** roadEdgeKey → transport edge id, in chain-discovery order. */
  edgeOfMeshEdge: Map<string, number>;
  /** Transport edge id of each lane (by lane index), or -1 when a settlement is missing. */
  laneEdgeIds: number[];
}

function buildTransport(
  net: LandNetwork,
  state: WorldState,
  lanes: readonly WaterLane[],
  riverThreshold: number,
): TransportBuild {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const { roadGraph } = net;
  const nodeOfCell = new Map<number, number>();
  let nodeCount = 0;
  const nodeAt = (c: number): number => {
    let n = nodeOfCell.get(c);
    if (n === undefined) {
      n = nodeCount++;
      nodeOfCell.set(c, n);
    }
    return n;
  };

  const nodeOfSettlement = new Map<number, number>();
  const settlementCells = new Set<number>();
  for (const s of [...state.settlements].sort((a, b) => a.id - b.id)) {
    nodeOfSettlement.set(s.id, nodeAt(s.cellId));
    settlementCells.add(s.cellId);
  }

  const neighbours = new Map<number, number[]>();
  const neighboursOf = (c: number): number[] => {
    let list = neighbours.get(c);
    if (!list) {
      list = [...(roadGraph.nodeNeighbors.get(c) ?? [])].sort((a, b) => a - b);
      neighbours.set(c, list);
    }
    return list;
  };
  const isNodeCell = (c: number): boolean => {
    if (settlementCells.has(c)) return true;
    const nb = neighboursOf(c);
    return nb.length !== 2 || surfaceOf(net, c, nb[0]!) !== surfaceOf(net, c, nb[1]!);
  };

  // Symmetric trail factor for an undirected chain: the mean of both directions, each heading to its chain end.
  const chainEdgeKm = (u: number, v: number, surface: RoadSurface, start: number, end: number): number => {
    const i = halfEdgeIndex(state, u, v);
    if (surface !== 'trail') return roadEffectiveKm(state, u, v, i, surface);
    const km = dist[i]! / 1000;
    const j = halfEdgeIndex(state, v, u);
    const fwd = trailTerrainFactor(state, net, u, v, i, riverThreshold, end);
    const back = trailTerrainFactor(state, net, v, u, j, riverThreshold, start);
    return km * 0.5 * (fwd + back);
  };

  const edges: TransportEdge[] = [];
  const edgeOfMeshEdge = new Map<string, number>();
  const cells = [...roadGraph.nodes].sort((a, b) => a - b);
  for (const c of cells) {
    if (!isNodeCell(c)) continue;
    for (const first of neighboursOf(c)) {
      if (edgeOfMeshEdge.has(roadEdgeKey(c, first))) continue;
      const chain = [c, first];
      let prev = c;
      let cur = first;
      while (!isNodeCell(cur)) {
        const nb = neighboursOf(cur);
        const next = nb[0] === prev ? nb[1]! : nb[0]!;
        chain.push(next);
        prev = cur;
        cur = next;
      }
      const surface = surfaceOf(net, c, first);
      const id = edges.length;
      let lengthKm = 0;
      for (let k = 0; k < chain.length - 1; k++) {
        lengthKm += chainEdgeKm(chain[k]!, chain[k + 1]!, surface, c, cur);
        edgeOfMeshEdge.set(roadEdgeKey(chain[k]!, chain[k + 1]!), id);
      }
      edges.push({ id, a: nodeAt(c), b: nodeAt(cur), lengthKm, mode: surface });
    }
  }

  const laneEdgeIds = lanes.map((lane) => {
    const a = nodeOfSettlement.get(lane.fromSettlementId);
    const b = nodeOfSettlement.get(lane.toSettlementId);
    if (a === undefined || b === undefined) return -1;
    const id = edges.length;
    edges.push({ id, a, b, lengthKm: lane.lengthKm, mode: lane.mode });
    return id;
  });

  const edgesOfLink = new Map<number, number[]>();
  for (const link of net.links) {
    const ids: number[] = [];
    for (let k = 0; k < link.cells.length - 1; k++) {
      const id = edgeOfMeshEdge.get(roadEdgeKey(link.cells[k]!, link.cells[k + 1]!));
      if (id !== undefined && ids[ids.length - 1] !== id) ids.push(id);
    }
    edgesOfLink.set(link.id, ids);
  }

  return { graph: { nodeCount, edges, nodeOfSettlement }, edgesOfLink, edgeOfMeshEdge, laneEdgeIds };
}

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
function endPolities(state: WorldState, link: LandLink): [number, number] {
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
function linkIsAtLeast(net: LandNetwork, link: LandLink, tier: RoadSurface): boolean {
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
function networkPerTonne(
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
function meshStep(state: WorldState, u: number, v: number): number {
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
function throughTownsOnTheWay(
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
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const found = findMeshPath(
    state,
    start,
    goal,
    net.roadGraph,
    (u, v, i) => {
      const e = onLine(u, v, i);
      // Search objective only: existing road counts at REUSE_TRAVEL_SHARE, and a step into a town on
      // the way at SETTLEMENT_PULL_SHARE. Both lower the cost, so the maxCost prune stays sound.
      const cost = e.searchBuild + W * e.perTonne * (e.existing ? REUSE_TRAVEL_SHARE : 1);
      return v !== goal && settlementCells.has(v) ? cost * SETTLEMENT_PULL_SHARE : cost;
    },
    {
      minCostPerMeter: (cheapestPerKm * REUSE_TRAVEL_SHARE * SETTLEMENT_PULL_SHARE) / 1000,
      maxRawMeters: UPGRADE_SEARCH_BOUND_RATIO * current.lengthKm * 1000,
      maxCost: force ? Infinity : statusQuo * (1 + 1e-9),
      scratch: scratchFor(state),
    },
  );
  if (!found) return null;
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
function edgeKeysOf(cells: readonly number[]): string[] {
  let keys = edgeKeysByCells.get(cells);
  if (!keys) {
    keys = [];
    for (let k = 0; k < cells.length - 1; k++) keys.push(roadEdgeKey(cells[k]!, cells[k + 1]!));
    edgeKeysByCells.set(cells, keys);
  }
  return keys;
}

/** The links that use each edge (by link id), kept up by the callers that move links. */
interface EdgeUsers {
  usersOf: Map<string, Set<number>>;
  linkById: Map<number, LandLink>;
}

function buildEdgeUsers(net: LandNetwork): EdgeUsers {
  const usersOf = new Map<string, Set<number>>();
  for (const l of net.links) {
    for (const key of edgeKeysOf(l.cells)) (usersOf.get(key) ?? usersOf.set(key, new Set()).get(key)!).add(l.id);
  }
  return { usersOf, linkById: new Map(net.links.map((l) => [l.id, l])) };
}

/** Gives `link` new cells, keeping `users` in step. */
function moveLink(users: EdgeUsers, link: LandLink, cells: number[]): void {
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

function settleSurfaces(net: LandNetwork, keys: Iterable<string>, users?: EdgeUsers): void {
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
function applyUpgradeLine(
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

/** Capitals of polities that share a border (adjacent cells with different non-zero polityIds), low id first. */
export function borderingCapitalPairs(state: WorldState): Array<[number, number]> {
  const { mesh, cells } = state;
  const borders = new Set<string>();
  for (let u = 0; u < mesh.cellCount; u++) {
    const pu = cells.polityId[u]!;
    if (pu === 0) continue;
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      const pv = cells.polityId[mesh.cellNeighborIds[i]!]!;
      if (pv !== 0 && pv > pu) borders.add(`${pu}:${pv}`);
    }
  }
  const capital = new Map<number, number>();
  for (const s of [...state.settlements].sort((a, b) => a.id - b.id)) {
    if (s.administrativeTier === 'capital' && !capital.has(s.polityId)) capital.set(s.polityId, s.id);
  }
  const pairs = new Map<string, [number, number]>();
  for (const key of borders) {
    const [pa, pb] = key.split(':').map(Number) as [number, number];
    const ca = capital.get(pa);
    const cb = capital.get(pb);
    if (ca === undefined || cb === undefined || ca === cb) continue;
    const pair: [number, number] = ca < cb ? [ca, cb] : [cb, ca];
    pairs.set(`${pair[0]}:${pair[1]}`, pair);
  }
  return [...pairs.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Length-weighted mean of the assigned traffic, by class, over the link's mesh edges. */
function linkTraffic(
  state: WorldState,
  link: LandLink,
  transport: TransportBuild,
  assignment: AssignmentResult,
): TrafficByClass {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const out: TrafficByClass = { market: 0, goods: 0, state: 0 };
  let total = 0;
  for (let k = 0; k < link.cells.length - 1; k++) {
    const u = link.cells[k]!;
    const v = link.cells[k + 1]!;
    const km = dist[halfEdgeIndex(state, u, v)]! / 1000;
    total += km;
    const id = transport.edgeOfMeshEdge.get(roadEdgeKey(u, v));
    if (id === undefined) continue;
    const t = assignment.edgeTraffic[id]!;
    out.market += km * t.market;
    out.goods += km * t.goods;
    out.state += km * t.state;
  }
  if (total > 0) {
    out.market /= total;
    out.goods /= total;
    out.state /= total;
  }
  return out;
}

export interface CartStepResult {
  /** Decisions in the order they were made (best benefit per cost first). */
  decisions: UpgradeDecision[];
  searches: number;
}

/** Benefit per unit of build cost of a candidate (Infinity for a free line that saves anything). */
function benefitPerCost(c: UpgradeCandidate): number {
  let cost = 0;
  for (const v of c.buildCostByPolity.values()) cost += v;
  const benefit = c.statusQuoCost - c.newTravelCost;
  return cost > 0 ? benefit / cost : benefit > 0 ? Number.POSITIVE_INFINITY : 0;
}

type UpgradeLine = NonNullable<ReturnType<typeof findUpgradeLine>>;

/**
 * Lazy greedy order (fix round 1, rule 3): repeatedly take the eligible candidate with the highest
 * benefit per cost (ties by link id). If the network has changed since it was searched, search it
 * again first, and decide it only if it still ranks first; otherwise put it back with its new ratio.
 * `decide` returns true when it built the line. Each link is decided at most once per call.
 */
function greedyUpgrades(
  state: WorldState,
  net: LandNetwork,
  first: ReadonlyArray<{ link: LandLink; w: number; line: UpgradeLine }>,
  tier: 'unpaved-road' | 'paved-road',
  riverThreshold: number,
  eligible: (link: LandLink) => boolean,
  decide: (link: LandLink, line: UpgradeLine) => boolean,
): number {
  let version = 0;
  let searches = 0;
  const pool = first.map((c) => ({ ...c, ratio: benefitPerCost(c.line.candidate), version: 0 }));
  const better = (x: (typeof pool)[number], y: (typeof pool)[number]): boolean =>
    x.ratio > y.ratio || (x.ratio === y.ratio && x.link.id < y.link.id);
  for (;;) {
    let bestIdx = -1;
    for (let k = 0; k < pool.length; k++) {
      if (!eligible(pool[k]!.link)) continue;
      if (bestIdx < 0 || better(pool[k]!, pool[bestIdx]!)) bestIdx = k;
    }
    if (bestIdx < 0) break;
    const c = pool[bestIdx]!;
    if (c.version !== version) {
      searches++;
      const line = findUpgradeLine(state, net, c.link, tier, c.w, riverThreshold);
      if (!line) {
        pool.splice(bestIdx, 1);
        continue;
      }
      c.line = line;
      c.ratio = benefitPerCost(line.candidate);
      c.version = version;
      // Still first among the eligible? Otherwise look again.
      if (pool.some((o) => o !== c && eligible(o.link) && better(o, c))) continue;
    }
    pool.splice(bestIdx, 1);
    if (decide(c.link, c.line)) version++;
  }
  return searches;
}

/**
 * One pass's cart-road step (§6.6). Every link with weight that is not yet cart road or better
 * throughout gets a first-look line; candidates are then decided in lazy greedy order of benefit per
 * cost (`greedyUpgrades`), each one yes/no for the whole link, and a line that pays is applied at
 * once, so later candidates see it.
 */
export function runCartStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): CartStepResult {
  const links = [...net.links].sort((a, b) => a.id - b.id);
  let searches = 0;
  const first: Array<{ link: LandLink; w: number; line: UpgradeLine }> = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (!(w > 0) || linkIsAtLeast(net, link, 'unpaved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold);
    if (line) first.push({ link, w, line });
  }
  const decisions: UpgradeDecision[] = [];
  searches += greedyUpgrades(state, net, first, 'unpaved-road', riverThreshold, () => true, (link, line) => {
    const d = decideCartUpgrades([line.candidate])[0]!;
    decisions.push(d);
    if (d.built) applyUpgradeLine(net, link, line, 'unpaved-road');
    return d.built;
  });
  return { decisions, searches };
}

export interface PavedStepResult {
  /** Decisions in the order they were made. */
  decisions: UpgradeDecision[];
  /** First-look candidates, in link id order. */
  firstLook: UpgradeCandidate[];
  searches: number;
}

/** True for a settlement a state builds its paved roads out from: a capital or provincial seat. */
function isSeat(s: { administrativeTier: string }): boolean {
  return s.administrativeTier === 'capital' || s.administrativeTier === 'provincial';
}

/** True when some network edge at `cell` is paved. */
function onPavedRoad(net: LandNetwork, cell: number): boolean {
  for (const nb of net.roadGraph.nodeNeighbors.get(cell) ?? []) {
    if (net.surfaceOfEdge.get(roadEdgeKey(cell, nb)) === 'paved-road') return true;
  }
  return false;
}

/**
 * One pass's paved step (§6.6, rulings 2–3, rework D, fix round 1). Each polity may spend `budgets`
 * (this pass's `pavingBudgets`) minus what `committed` says it has already spent on paving earlier in
 * the run, never below 0. Every weighted link not yet paved throughout gets a first-look line. The
 * candidates are decided in lazy greedy order of benefit per cost (`greedyUpgrades`), but a link may
 * be paved only while one of its end settlements is a capital or provincial seat or already on a
 * paved road (paving grows outward from the state's seats), so later links see the trunks paved
 * first. Built lines are applied to `net` and what each polity paid is added to `committed`.
 */
export function runPavedStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  budgets: ReadonlyMap<number, number>,
  committed: Map<number, number>,
  riverThreshold: number,
): PavedStepResult {
  const available = new Map<number, number>();
  for (const [id, v] of budgets) available.set(id, Math.max(0, v - (committed.get(id) ?? 0)));
  const links = [...net.links].sort((a, b) => a.id - b.id);
  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  let searches = 0;

  const first: Array<{ link: LandLink; w: number; line: UpgradeLine }> = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (!(w > 0) || linkIsAtLeast(net, link, 'paved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', w, riverThreshold);
    if (line) first.push({ link, w, line });
  }
  const firstLook = first.map((c) => c.line.candidate);

  const eligible = (link: LandLink): boolean => {
    for (const id of [link.fromSettlementId, link.toSettlementId]) {
      const s = settlementById.get(id);
      if (s && (isSeat(s) || onPavedRoad(net, s.cellId))) return true;
    }
    return false;
  };

  const decisions: UpgradeDecision[] = [];
  searches += greedyUpgrades(state, net, first, 'paved-road', riverThreshold, eligible, (link, line) => {
    const d = decidePavedUpgrades([line.candidate], available)[0]!;
    decisions.push(d);
    if (!d.built) return false;
    applyUpgradeLine(net, link, line, 'paved-road');
    for (const [polity, cost] of d.paidByPolity ?? d.buildCostByPolity) {
      committed.set(polity, (committed.get(polity) ?? 0) + cost);
    }
    return true;
  });
  return { decisions, firstLook, searches };
}

/** The path with every loop cut out: from the first visit of a cell straight on from its last visit. */
function withoutLoops(path: readonly number[]): number[] {
  const out: number[] = [];
  const at = new Map<number, number>();
  for (const c of path) {
    const seen = at.get(c);
    if (seen !== undefined) {
      for (const dropped of out.splice(seen + 1)) at.delete(dropped);
      continue;
    }
    at.set(c, out.length);
    out.push(c);
  }
  return out;
}

/**
 * Fix round 1, rule 1 after the fact: a later line can make a stretch of an earlier one redundant.
 * Link lines are cut at settlement cells and where the surface or the lowest-id link using an edge
 * changes (as emitted routes are). A road stretch whose ends are joined by other road of its surface or better no longer than
 * REDUNDANT_DETOUR_RATIO times the stretch is given up: every link running all of it moves onto the
 * other road and what no link uses any more goes back to trail (no one pays its upkeep). The other road may include cart road
 * that can be raised to the stretch's surface; it is raised (paving the existing road instead of
 * keeping a parallel one; this is not charged to any budget). Repeats until nothing changes.
 * Returns the number of stretches given up.
 */
export function consolidateRedundantRoads(state: WorldState, net: LandNetwork, riverThreshold: number): number {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const km = (u: number, v: number): number => dist[halfEdgeIndex(state, u, v)]! / 1000;
  let removed = 0;
  // Edges on some link line and their users: built once, and kept up as links are moved below.
  const users = buildEdgeUsers(net);
  const usersOf = users.usersOf;
  const linkById = users.linkById;
  for (let changed = true; changed; ) {
    changed = false;
    for (const link of [...net.links].sort((x, y) => x.id - y.id)) {
      const cells = link.cells;
      const cellKeys = edgeKeysOf(cells);
      const lowestUser = (key: string): number => {
        let low = Infinity;
        for (const id of usersOf.get(key)!) if (id < low) low = id;
        return low;
      };
      /** Whether edges k - 1 and k of the line differ in surface or in their lowest user. */
      const differ = (k: number): boolean => {
        const before = cellKeys[k - 1]!;
        const after = cellKeys[k]!;
        return (net.surfaceOfEdge.get(before) ?? 'trail') !== (net.surfaceOfEdge.get(after) ?? 'trail') || lowestUser(before) !== lowestUser(after);
      };
      const isBreak = (k: number): boolean =>
        k === 0 ||
        k === cells.length - 1 ||
        settlementCells.has(cells[k]!) ||
        differ(k);
      let start = 0;
      for (let k = 1; k < cells.length && !changed; k++) {
        if (!isBreak(k)) continue;
        const a = start;
        start = k;
        const stretch = cells.slice(a, k + 1);
        const keys = stretch.slice(1).map((c, j) => roadEdgeKey(stretch[j]!, c));
        const surface = net.surfaceOfEdge.get(keys[0]!) ?? 'trail';
        if (surface === 'trail') continue;
        if (keys.some((key) => net.pinnedEdges.has(key))) continue;
        let len = 0;
        for (let j = 0; j < stretch.length - 1; j++) len += km(stretch[j]!, stretch[j + 1]!);
        const own = new Set(keys);
        const from = stretch[0]!;
        const to = stretch[stretch.length - 1]!;
        if (from === to) continue;
        const limit = REDUNDANT_DETOUR_RATIO * len * (1 + 1e-12);
        const best = new Map<number, number>([[from, 0]]);
        const prev = new Map<number, number>();
        const heap = new MinHeap();
        heap.push(from, 0);
        let reached = false;
        while (heap.size > 0) {
          const { id: c, key } = heap.pop()!;
          if (key > best.get(c)!) continue;
          if (c === to) {
            reached = true;
            break;
          }
          for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
            const ek = roadEdgeKey(c, nb);
            const sf = net.surfaceOfEdge.get(ek) ?? 'trail';
            if (own.has(ek) || sf === 'trail' || net.pinnedEdges.has(ek)) continue;
            // Cart road may stand in for a paved stretch if it could be paved: the links move onto it
            // and it is paved (not charged: it replaces a road the state already keeps).
            if (SURFACE_RANK[sf] < SURFACE_RANK[surface]) {
              if (!Number.isFinite(buildCost(state, c, nb, halfEdgeIndex(state, c, nb), surface, riverThreshold))) continue;
            }
            const d = key + km(c, nb);
            if (d > limit || d >= (best.get(nb) ?? Infinity)) continue;
            best.set(nb, d);
            prev.set(nb, c);
            heap.push(nb, d);
          }
        }
        if (!reached) continue;
        const alt = [to];
        while (alt[alt.length - 1] !== from) alt.push(prev.get(alt[alt.length - 1]!)!);
        alt.reverse();
        // Rule 2 comes first: never move a line onto road that passes next to a town without entering it.
        const onAlt = new Set(alt);
        const skirts = alt.slice(1, -1).some((c) => {
          for (let q = state.mesh.cellNeighborOffsets[c]!; q < state.mesh.cellNeighborOffsets[c + 1]!; q++) {
            const nb = state.mesh.cellNeighborIds[q]!;
            if (settlementCells.has(nb) && !onAlt.has(nb)) return true;
          }
          return false;
        });
        if (skirts) continue;
        /** True when `town` has an edge of the stretch's surface or better used by a link other than `except` (and not in the stretch). */
        const spurStays = (town: number, except: number): boolean => {
          for (const nb of net.roadGraph.nodeNeighbors.get(town) ?? []) {
            const ek = roadEdgeKey(town, nb);
            if (own.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[surface]) continue;
            const users = usersOf.get(ek);
            if (users && [...users].some((id) => id !== except)) return true;
          }
          return false;
        };
        const allPaved = (line: readonly number[]): boolean =>
          line.slice(1).every((c, q) => {
            const ek = roadEdgeKey(line[q]!, c);
            return (own.has(ek) ? surface : surfaceOf(net, line[q]!, c)) === 'paved-road' || (alt.includes(line[q]!) && alt.includes(c) && surface === 'paved-road');
          });
        const passesNext = (line: readonly number[], town: number): boolean =>
          line.slice(1, -1).some((c) => meshStep(state, c, town) >= 0);
        // Every link running a whole stretch moves onto the other road. A line that would then visit
        // a cell twice drops the loop between the two visits, so it stays a simple path.
        const planMoves = (
          give: readonly number[],
          take: readonly number[],
        ): Array<{ user: LandLink; cells: number[] }> | null => {
          const giveKeys = give.slice(1).map((c, q) => roadEdgeKey(give[q]!, c));
          const users = usersOf.get(giveKeys[0]!);
          if (!users) return null;
          const whole = [...users].filter((id) => giveKeys.every((key) => usersOf.get(key)?.has(id)));
          if (whole.length === 0) return null;
          const out: Array<{ user: LandLink; cells: number[] }> = [];
          for (const id of whole.sort((x, y) => x - y)) {
            const user = linkById.get(id)!;
            const i = user.cells.indexOf(give[0]!);
            const j = user.cells.indexOf(give[give.length - 1]!);
            if (i < 0 || j < 0 || Math.abs(i - j) !== give.length - 1) return null;
            const lo = Math.min(i, j);
            const hi = Math.max(i, j);
            const middle = i < j ? take : [...take].reverse();
            const moved = withoutLoops([...user.cells.slice(0, lo), ...middle, ...user.cells.slice(hi + 1)]);
            // A line keeps every town it went through (rule 2), unless the town stays on road by a
            // spur another link still uses and the moved line does not then pass next to it paved.
            const kept = new Set(moved);
            const dropped = user.cells.filter((c) => settlementCells.has(c) && !kept.has(c));
            if (dropped.some((town) => !spurStays(town, user.id) || (allPaved(moved) && passesNext(moved, town)))) return null;
            out.push({ user, cells: moved });
          }
          return out;
        };
        let moves = planMoves(stretch, alt);
        let take: readonly number[] = alt;
        let give: readonly string[] = keys;
        if (!moves) {
          // The stretch goes through a town the other road skirts: keep the stretch and give up the
          // other road instead, when it is one stretch of the same surface run by whole links.
          const altKeys = alt.slice(1).map((c, q) => roadEdgeKey(alt[q]!, c));
          const sameSurface = altKeys.every((key) => net.surfaceOfEdge.get(key) === surface && !net.pinnedEdges.has(key));
          const reverse = sameSurface ? planMoves(alt, stretch) : null;
          if (!reverse) continue;
          moves = reverse;
          take = stretch;
          give = altKeys;
        }
        for (let q = 0; q < take.length - 1; q++) {
          const ek = roadEdgeKey(take[q]!, take[q + 1]!);
          if (SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[surface]) net.surfaceOfEdge.set(ek, surface);
        }
        const before = new Set<string>(give);
        for (const m of moves) {
          for (let q = 0; q < m.user.cells.length - 1; q++) before.add(roadEdgeKey(m.user.cells[q]!, m.user.cells[q + 1]!));
          moveLink(users, m.user, m.cells);
        }
        settleSurfaces(net, before, users);
        removed++;
        changed = true;
      }
      if (changed) break;
    }
  }
  return removed;
}

/**
 * Fix round 1, rule 2 after the fact: a town that gained road after a line was built beside it. Every
 * stretch of road on a link line is bent through the towns it passes next to (`throughTownsOnTheWay`);
 * the new steps are raised to the lowest surface of the stretch they replace (only where that is
 * buildable) and road no link uses any more goes back to trail. Not charged to any budget: the bends
 * are a few cells. Returns the number of lines bent.
 */
export function bendLinesThroughTowns(state: WorldState, net: LandNetwork, riverThreshold: number): number {
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  let bent = 0;
  for (const link of [...net.links].sort((a, b) => a.id - b.id)) {
    // A link may only bend (and raise new steps) up to its own lowest surface: a trail link that
    // borrows a paved stretch from another link must never invent unowned paved detour edges.
    let linkTier: RoadSurface = 'paved-road';
    for (let k = 0; k < link.cells.length - 1; k++) {
      const sf = net.surfaceOfEdge.get(roadEdgeKey(link.cells[k]!, link.cells[k + 1]!)) ?? 'trail';
      if (SURFACE_RANK[sf] < SURFACE_RANK[linkTier]) linkTier = sf;
    }
    if (linkTier === 'trail') continue;
    // Only stretches of road are bent; the legs take the lowest surface of the stretch they replace,
    // capped at the link's own surface.
    const windowTier = (p: readonly number[], a: number, b: number): RoadSurface | null => {
      let t: RoadSurface = linkTier;
      for (let k = a; k < b; k++) {
        const key = roadEdgeKey(p[k]!, p[k + 1]!);
        if (net.pinnedEdges.has(key)) return null;
        const sf = net.surfaceOfEdge.get(key) ?? 'trail';
        if (SURFACE_RANK[sf] < SURFACE_RANK[t]) t = sf;
      }
      return t === 'trail' ? null : t;
    };
    const { path: cells, raised } = throughTownsOnTheWay(
      state,
      net,
      link.cells,
      settlementCells,
      (u, v, i, t) =>
        t !== 'trail' &&
        (SURFACE_RANK[surfaceOf(net, u, v)] >= SURFACE_RANK[t] || Number.isFinite(buildCost(state, u, v, i, t, riverThreshold))),
      windowTier,
    );
    if (raised.size === 0) continue;
    const before = link.cells;
    net.roadGraph.addPath(cells);
    for (const [key, t] of raised) {
      if (SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail'] < SURFACE_RANK[t]) net.surfaceOfEdge.set(key, t);
    }
    link.cells = cells;
    settleSurfaces(net, before.slice(1).map((c, k) => roadEdgeKey(before[k]!, c)));
    bent++;
  }
  return bent;
}

/**
 * A loop of road shorter than this many median mesh edges round is a small loop: two roads a cell or
 * two apart (fix round 2). About 105 km on seed 2026 continents.
 */
export const SMALL_LOOP_EDGES = 7;

const medianEdgeKmByCache = new WeakMap<object, number>();
/** Median length (km) of a half-edge between two dry land cells. */
function medianDryEdgeKm(state: WorldState): number {
  const spatial = getRouteSpatialCache(state);
  const hit = medianEdgeKmByCache.get(spatial);
  if (hit !== undefined) return hit;
  const { mesh } = state;
  const all: number[] = [];
  for (let u = 0; u < mesh.cellCount; u++) {
    if (!isDryLandCell(state, u)) continue;
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      if (isDryLandCell(state, mesh.cellNeighborIds[i]!)) all.push(spatial.halfEdgeDistMeters[i]!);
    }
  }
  all.sort((x, y) => x - y);
  const km = all.length > 0 ? all[all.length >> 1]! / 1000 : 0;
  medianEdgeKmByCache.set(spatial, km);
  return km;
}

/**
 * Fix round 2: a link gives up a run of road only it uses when the run's ends are joined by other
 * road of the link's own (lowest) surface or better, and the link with the run replaced by that road
 * is no longer than REDUNDANT_DETOUR_RATIO times its line (rule 1, decided again now that the other
 * road exists). So that a long link is never sent far round to save a short run, the other road must
 * also be within REDUNDANT_DETOUR_RATIO of the run, or close a small loop with it (shorter than
 * SMALL_LOOP_EDGES median edges round). A run is tried whole and, failing that, each stretch of it
 * between its ends and the junctions on it. A town on the run must keep road of that surface by
 * another link. Returns the number of runs given up.
 */
export function rerouteOntoExistingRoad(state: WorldState, net: LandNetwork): number {
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const settlementCells = new Set(state.settlements.map((s) => s.cellId));
  const km = (u: number, v: number): number => dist[halfEdgeIndex(state, u, v)]! / 1000;
  const smallLoopKm = SMALL_LOOP_EDGES * medianDryEdgeKm(state);
  let moved = 0;
  // The links that use each edge: built once, and kept up as a link is moved below (only then do they change).
  const users = buildEdgeUsers(net);
  const usersOf = users.usersOf;
  for (const link of [...net.links].sort((a, b) => a.id - b.id)) {
    for (let again = true; again; ) {
      again = false;
      const cells = link.cells;
      const keys = cells.slice(1).map((c, k) => roadEdgeKey(cells[k]!, c));
      if (keys.some((key) => net.pinnedEdges.has(key))) break;
      let tier: RoadSurface = 'paved-road';
      for (const key of keys) {
        const sf = net.surfaceOfEdge.get(key) ?? 'trail';
        if (SURFACE_RANK[sf] < SURFACE_RANK[tier]) tier = sf;
      }
      if (tier === 'trail') break;
      let lineKm = 0;
      for (let k = 0; k < cells.length - 1; k++) lineKm += km(cells[k]!, cells[k + 1]!);
      // Maximal runs of edges only this link uses.
      for (let k = 0; k < keys.length && !again; ) {
        if (usersOf.get(keys[k]!)!.size !== 1) {
          k++;
          continue;
        }
        let e = k;
        while (e + 1 < keys.length && usersOf.get(keys[e + 1]!)!.size === 1) e++;
        const runKeys = new Set(keys.slice(k, e + 1));
        const runStart = k;
        const runEnd = e + 1;
        k = e + 1;
        // Other road can leave the run only where road of the link's surface or better branches off
        // it, so the run is tried whole and then cut at those junctions, longest stretch first: two
        // roads into one town from the same cell part at a junction inside the run, not at its ends.
        const atJunction = (q: number): boolean => {
          for (const nb of net.roadGraph.nodeNeighbors.get(cells[q]!) ?? []) {
            const ek = roadEdgeKey(cells[q]!, nb);
            if (!runKeys.has(ek) && SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] >= SURFACE_RANK[tier]) return true;
          }
          return false;
        };
        const cuts: number[] = [];
        for (let q = runStart; q <= runEnd; q++) if (q === runStart || q === runEnd || atJunction(q)) cuts.push(q);
        const stretches: Array<[number, number]> = [];
        for (let a = 0; a < cuts.length; a++) for (let b = a + 1; b < cuts.length; b++) stretches.push([cuts[a]!, cuts[b]!]);
        stretches.sort((x, y) => y[1] - y[0] - (x[1] - x[0]) || x[0] - y[0]);
        for (const [i, j] of stretches) {
          if (tryStretch(i, j - 1)) {
            again = true;
            break;
          }
        }
      }
      function tryStretch(start: number, e: number): boolean {
        const runKeys = new Set(keys.slice(start, e + 1));
        const from = cells[start]!;
        const to = cells[e + 1]!;
        let runKm = 0;
        for (let q = start; q <= e; q++) runKm += km(cells[q]!, cells[q + 1]!);
        // The link's own limit is judged below on the link as it would be, with the run replaced and
        // any cells it then visits twice cut out: other road that doubles back along the link (two
        // roads into one town from the same cell) can be long itself and still shorten the link.
        const altLimit = Math.max(REDUNDANT_DETOUR_RATIO * runKm, smallLoopKm - runKm, 0);
        const limit = altLimit * (1 + 1e-12);
        if (!(limit > 0) || from === to) return false;
        const best = new Map<number, number>([[from, 0]]);
        const prev = new Map<number, number>();
        const heap = new MinHeap();
        heap.push(from, 0);
        let reached = false;
        while (heap.size > 0) {
          const { id: c, key } = heap.pop()!;
          if (key > best.get(c)!) continue;
          if (c === to) {
            reached = true;
            break;
          }
          for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
            const ek = roadEdgeKey(c, nb);
            if (runKeys.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[tier]) continue;
            const d = key + km(c, nb);
            if (d > limit || d >= (best.get(nb) ?? Infinity)) continue;
            best.set(nb, d);
            prev.set(nb, c);
            heap.push(nb, d);
          }
        }
        if (!reached) return false;
        const alt = [to];
        while (alt[alt.length - 1] !== from) alt.push(prev.get(alt[alt.length - 1]!)!);
        alt.reverse();
        const next = withoutLoops([...cells.slice(0, start), ...alt, ...cells.slice(e + 2)]);
        let nextKm = 0;
        for (let q = 0; q < next.length - 1; q++) nextKm += km(next[q]!, next[q + 1]!);
        if (nextKm > REDUNDANT_DETOUR_RATIO * lineKm * (1 + 1e-12)) return false;
        // Towns the run went through keep road of the link's surface through another link.
        const kept = new Set(next);
        const stranded = cells.slice(start + 1, e + 1).some((town) => {
          if (!settlementCells.has(town) || kept.has(town)) return false;
          for (const nb of net.roadGraph.nodeNeighbors.get(town) ?? []) {
            const ek = roadEdgeKey(town, nb);
            if (runKeys.has(ek) || SURFACE_RANK[net.surfaceOfEdge.get(ek) ?? 'trail'] < SURFACE_RANK[tier]) continue;
            if ([...(usersOf.get(ek) ?? [])].some((id) => id !== link.id)) return false;
          }
          return true;
        });
        if (stranded || next[0] !== cells[0] || next[next.length - 1] !== cells[cells.length - 1]) return false;
        moveLink(users, link, next);
        settleSurfaces(net, keys, users);
        moved++;
        return true;
      }
    }
  }
  return moved;
}

/**
 * Bends lines through towns, gives up redundant stretches and moves links onto existing road, in turn,
 * until none of them changes anything (at most 8 rounds).
 */
export function tidyRoads(state: WorldState, net: LandNetwork, riverThreshold: number): void {
  for (let round = 0; round < 8; round++) {
    const bent = bendLinesThroughTowns(state, net, riverThreshold);
    const removed = consolidateRedundantRoads(state, net, riverThreshold);
    const rerouted = rerouteOntoExistingRoad(state, net);
    if (bent + removed + rerouted === 0) return;
  }
}

// ---------------------------------------------------------------------------
// Post roads between bordering capitals (rework E)
// ---------------------------------------------------------------------------

export interface PostRoadPair {
  /** Settlement ids of the two capitals, low id first. */
  capitals: [number, number];
  /**
   * 'road': already joined by cart road or better; 'water': both ports on one sea or river lane
   * network; 'built': links upgraded and now joined; 'blocked': some link on the path could not be
   * built as a cart road at all (absolute grade limit, ice) and was left as trail; 'no-land-path':
   * the trail web does not join them.
   */
  status: 'road' | 'water' | 'built' | 'blocked' | 'no-land-path';
  /** Links raised to cart road by this step. */
  builtLinkIds: number[];
  /** Links on the path that no cart road line could be found for. */
  blockedLinkIds: number[];
}

/** True when cells a and b are joined over network edges of cart road or better. */
function joinedByRoad(net: LandNetwork, a: number, b: number): boolean {
  const seen = new Set<number>([a]);
  const queue = [a];
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q]!;
    if (c === b) return true;
    for (const nb of net.roadGraph.nodeNeighbors.get(c) ?? []) {
      if (seen.has(nb) || surfaceOf(net, c, nb) === 'trail') continue;
      seen.add(nb);
      queue.push(nb);
    }
  }
  return false;
}

/**
 * Rework E, the post road: a builder rule, not an economic decision. For each pair of bordering
 * capitals on one landmass that are neither joined by a continuous cart-or-better road nor both ports
 * on one water-lane network, every link of the cheapest land path between them over the trail web
 * (by current per-tonne cost) that is not yet cart road throughout is raised to cart road as a whole
 * link, at any cost and outside any budget. A link no cart road line can be found for stays as it is
 * and the pair is recorded as 'blocked'. Paved joins still come only from traffic.
 */
export function buildPostRoads(
  state: WorldState,
  net: LandNetwork,
  lanes: readonly WaterLane[],
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): PostRoadPair[] {
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const landComp = computeDryLandComponents(state);
  // Water-lane networks: union-find over settlement ids.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    while (parent.get(x)! !== x) x = parent.get(x)!;
    return x;
  };
  for (const lane of lanes) {
    for (const id of [lane.fromSettlementId, lane.toSettlementId]) if (!parent.has(id)) parent.set(id, id);
    const ra = find(lane.fromSettlementId);
    const rb = find(lane.toSettlementId);
    if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
  }
  const links = [...net.links].sort((a, b) => a.id - b.id);
  const out: PostRoadPair[] = [];
  for (const [ida, idb] of borderingCapitalPairs(state)) {
    const a = byId.get(ida)!;
    const b = byId.get(idb)!;
    if (a.population <= 0 || b.population <= 0) continue;
    if (landComp[a.cellId]! < 0 || landComp[a.cellId] !== landComp[b.cellId]) continue;
    const entry: PostRoadPair = { capitals: [ida, idb], status: 'road', builtLinkIds: [], blockedLinkIds: [] };
    out.push(entry);
    if (joinedByRoad(net, a.cellId, b.cellId)) continue;
    if (parent.has(ida) && parent.has(idb) && find(ida) === find(idb)) {
      entry.status = 'water';
      continue;
    }
    // Cheapest path over trail-web links between the two capital cells.
    const adj = new Map<number, Array<{ to: number; link: LandLink; cost: number }>>();
    for (const link of links) {
      const u = link.cells[0]!;
      const v = link.cells[link.cells.length - 1]!;
      const cost = linkCurrentCost(state, net, link, riverThreshold).perTonne;
      (adj.get(u) ?? adj.set(u, []).get(u)!).push({ to: v, link, cost });
      (adj.get(v) ?? adj.set(v, []).get(v)!).push({ to: u, link, cost });
    }
    const dist = new Map<number, number>([[a.cellId, 0]]);
    const via = new Map<number, { from: number; link: LandLink }>();
    const heap = new MinHeap();
    heap.push(a.cellId, 0);
    while (heap.size > 0) {
      const { id: c, key } = heap.pop()!;
      if (key > dist.get(c)!) continue;
      if (c === b.cellId) break;
      for (const { to, link, cost } of adj.get(c) ?? []) {
        const d = key + cost;
        if (d < (dist.get(to) ?? Infinity)) {
          dist.set(to, d);
          via.set(to, { from: c, link });
          heap.push(to, d);
        }
      }
    }
    if (!dist.has(b.cellId)) {
      entry.status = 'no-land-path';
      continue;
    }
    const path: LandLink[] = [];
    for (let c = b.cellId; c !== a.cellId; c = via.get(c)!.from) path.push(via.get(c)!.link);
    path.reverse();
    for (const link of path) {
      if (linkIsAtLeast(net, link, 'unpaved-road') || endsJoinedByRoad(state, net, link, 'unpaved-road')) continue;
      const w = Math.max(1, weightByLink.get(link.id) ?? 0);
      const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold, true);
      if (!line) {
        entry.blockedLinkIds.push(link.id);
        continue;
      }
      applyUpgradeLine(net, link, line, 'unpaved-road');
      entry.builtLinkIds.push(link.id);
    }
    entry.status = entry.blockedLinkIds.length > 0 ? 'blocked' : 'built';
  }
  return out;
}

const clamp = (lo: number, hi: number, x: number): number => Math.min(hi, Math.max(lo, x));

/** Income per head (see PROSPERITY_*), from a settlement's own fields; 0 people earn 0 per head. */
export function incomePerHead(production: GoodTonnes, throughput: number, population: number): number {
  if (!(population > 0)) return 0;
  let value = TRADE_MARGIN * throughput;
  for (const g of TRADE_GOODS) value += (production[g] ?? 0) * GOOD_VALUE[TRADE_GOOD_SPECS[g].valueToWeight];
  return value / population;
}

/**
 * The single prosperity function: used by the road economy's growth loop and by the settlement
 * ontology (settlement-commerce.ts), which recomputes it from settlement fields, so it is idempotent.
 */
export function prosperityFromIncome(production: GoodTonnes, throughput: number, population: number): number {
  const iph = incomePerHead(production, throughput, population);
  const lift = (PROSPERITY_RANGE * iph) / (iph + PROSPERITY_HALF_INCOME_PER_HEAD);
  return clamp(PROSPERITY_MIN, PROSPERITY_MAX, PROSPERITY_BASE + lift);
}

export function runRoadEconomy(
  state: WorldState,
  net: LandNetwork,
  lanes: readonly WaterLane[],
  riverThreshold: number,
  onPass?: (pass: number, net: LandNetwork) => void,
): RoadEconomyResult {
  const settlements = [...state.settlements].sort((a, b) => a.id - b.id);
  const settlementIds = settlements.map((s) => s.id);
  // Terrain-only: computed once per run.
  const hinterland = computeHinterlandScores(state);
  const base = computeBasePopulations(state, hinterland);
  const borderPairs = borderingCapitalPairs(state);
  const linksById = [...net.links].sort((a, b) => a.id - b.id);
  // Link end points never change (an upgrade moves a link's cells, not its settlements).
  const neighbourPairs = linksById.map((l) => [l.fromSettlementId, l.toSettlementId] as const);

  const population = new Map<number, number>();
  for (const s of settlements) population.set(s.id, s.pinned ? s.population : base.get(s.id)!);
  let prosperity = new Map<number, number>();
  let inputsAvailable = new Map<number, GoodTonnes>();
  let goods = new Map<number, SettlementGoods>();
  let pairs: DemandPair[] = [];
  const committedPaving = new Map<number, number>();
  const decisions: UpgradeDecision[] = [];
  const searchesPerPass: number[] = [];
  let lastCartWeight: ReadonlyMap<number, number> = new Map();

  const transportFor = (): TransportBuild => buildTransport(net, state, lanes, riverThreshold);

  for (let pass = 0; pass < ECONOMY_PASSES; pass++) {
    let searches = 0;
    goods = computeProductionAndDemand(state, population, prosperity, inputsAvailable, hinterland);
    const econ: EconSettlement[] = settlements.map((s) => ({
      id: s.id,
      polityId: s.polityId,
      tier: s.administrativeTier,
      population: population.get(s.id)!,
      goods: goods.get(s.id)!,
    }));

    // Demand and assignment over the network as it stands; the cost matrices and the assignment
    // share one set of searches.
    let transport = transportFor();
    const paths = new TransportPaths(transport.graph);
    const matrices = settlementCostMatrices(transport.graph, settlementIds, paths);
    const index = new Map(settlementIds.map((id, i) => [id, i]));
    pairs = buildDemand(
      econ,
      (a, b) => matrices.goods[index.get(a)!]![index.get(b)!]!,
      borderPairs,
      neighbourPairs,
      (a, b) => matrices.market[index.get(a)!]![index.get(b)!]!,
    );
    let assignment = assignTraffic(transport.graph, pairs, paths);

    // Cart roads: heaviest links first, each applied at once so later searches see it.
    const cartWeight = new Map<number, number>();
    lastCartWeight = cartWeight;
    for (const link of linksById) {
      cartWeight.set(link.id, weightedTraffic(linkTraffic(state, link, transport, assignment), 'unpaved-road'));
    }
    const cart = runCartStep(state, net, cartWeight, riverThreshold);
    searches += cart.searches;
    decisions.push(...cart.decisions);

    // Re-assign over the new cart roads, then paved roads within each polity's remaining budget.
    transport = transportFor();
    assignment = assignTraffic(transport.graph, pairs);
    if (pass >= FIRST_PAVING_PASS) {
      const pavedWeight = new Map<number, number>();
      for (const link of linksById) {
        pavedWeight.set(link.id, weightedTraffic(linkTraffic(state, link, transport, assignment), 'paved-road'));
      }
      const paved = runPavedStep(state, net, pavedWeight, pavingBudgets(econ, prosperity), committedPaving, riverThreshold);
      searches += paved.searches;
      decisions.push(...paved.decisions);
    }

    tidyRoads(state, net, riverThreshold);

    // Growth from the throughput of the post-cart assignment; next pass's workshop inputs.
    const nextPopulation = new Map<number, number>();
    const nextProsperity = new Map<number, number>();
    const nextInputs = new Map<number, GoodTonnes>();
    for (const s of settlements) {
      const thr = assignment.throughput.get(s.id) ?? 0;
      const b = base.get(s.id)!;
      const pop = s.pinned
        ? s.population
        : b * (1 + Math.min(TRADE_GROWTH_CAP, thr / (b * TRADE_GROWTH_THROUGHPUT_PER_BASE)));
      nextPopulation.set(s.id, pop);
      nextProsperity.set(s.id, prosperityFromIncome(goods.get(s.id)!.production, thr, pop));
      const inputs: GoodTonnes = {};
      const production = goods.get(s.id)!.production;
      for (const g of RAW_GOODS) {
        const t = production[g] ?? 0;
        if (t > 0) inputs[g] = t;
      }
      const arrived = assignment.arrivals.get(s.id) ?? {};
      for (const g of TRADE_GOODS) {
        const t = arrived[g] ?? 0;
        if (t > 0) inputs[g] = (inputs[g] ?? 0) + t;
      }
      nextInputs.set(s.id, inputs);
    }
    for (const [id, v] of nextPopulation) population.set(id, v);
    prosperity = nextProsperity;
    inputsAvailable = nextInputs;
    searchesPerPass.push(searches);
    onPass?.(pass, net);
  }

  // The post road between bordering capitals, then the final assignment over the final surfaces.
  const postRoads = buildPostRoads(state, net, lanes, lastCartWeight, riverThreshold);
  tidyRoads(state, net, riverThreshold);
  const transport = transportFor();
  const assignment = assignTraffic(transport.graph, pairs);
  const edgeTraffic = new Map<string, TrafficByClass>();
  for (const [key, id] of transport.edgeOfMeshEdge) edgeTraffic.set(key, { ...assignment.edgeTraffic[id]! });
  const laneTraffic = new Map<string, TrafficByClass>();
  lanes.forEach((lane, i) => {
    const id = transport.laneEdgeIds[i]!;
    if (id < 0) return;
    const lo = Math.min(lane.fromSettlementId, lane.toSettlementId);
    const hi = Math.max(lane.fromSettlementId, lane.toSettlementId);
    const key = `${lane.mode}:${lo}-${hi}`;
    const t = assignment.edgeTraffic[id]!;
    const acc = laneTraffic.get(key) ?? { market: 0, goods: 0, state: 0 };
    acc.market += t.market;
    acc.goods += t.goods;
    acc.state += t.state;
    laneTraffic.set(key, acc);
  });

  return {
    net,
    population,
    prosperity,
    goods,
    throughput: assignment.throughput,
    edgeTraffic,
    laneTraffic,
    decisions,
    postRoads,
    searchesPerPass,
  };
}
