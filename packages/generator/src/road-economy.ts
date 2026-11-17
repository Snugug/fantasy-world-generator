import { TRADE_GOOD_SPECS, TRADE_GOODS, haversineMeters, type WorldState } from '@fantasy-maps/core';
import {
  BUILD_COST_PER_KM,
  TRAIL_REUSE_FACTOR,
  buildCost,
  isTrailForbiddenCell,
  trailCostPerMeter,
  type LandLink,
  type LandNetwork,
  type RoadSurface,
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
  pavedFundingOrder,
  pavingBudgets,
  settlementCostMatrices,
  TransportPaths,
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
import {
  createRouteSearchScratch,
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

/** Per-tonne cost of one mesh edge at a surface: km × mode cost, × terrain factor on a trail. */
function perTonneCost(surface: RoadSurface, lengthKm: number, trailFactor: () => number): number {
  return lengthKm * MODE_COST_PER_TONNE_KM[surface] * (surface === 'trail' ? trailFactor() : 1);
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

/**
 * Whether an edge into cell `v` may be built at `tier` by anyone: a paved road is a state's work and
 * each edge is paid for by the polity holding its destination cell, so an edge into land no polity
 * holds (polityId 0) is never paved (§6.6). Cart roads are built by their users anywhere.
 */
function isBuildableAt(state: WorldState, v: number, tier: 'unpaved-road' | 'paved-road'): boolean {
  return tier !== 'paved-road' || state.cells.polityId[v] !== 0;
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
    perTonne += perTonneCost(surface, km, () => trailTerrainFactor(state, net, u, v, i, riverThreshold, goal));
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
    const km = dist[i]! / 1000;
    if (surface !== 'trail') return km;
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
// Upgrade line search (§6.6 step 2)
// ---------------------------------------------------------------------------

/**
 * §6.6 step 2. Minimises yearly build cost + weightedTonnes × travel cost. An edge may be built at
 * `tier` (if buildCost is finite) or left at its current surface at that surface's travel cost.
 * Returns the line and which of its edges are newly built.
 */
export function findUpgradeLine(
  state: WorldState,
  net: LandNetwork,
  link: LandLink,
  tier: 'unpaved-road' | 'paved-road',
  weightedTonnes: number,
  riverThreshold: number,
): { cells: number[]; builtEdges: Array<[number, number]>; candidate: UpgradeCandidate } | null {
  const start = link.cells[0];
  const goal = link.cells[link.cells.length - 1];
  if (start === undefined || goal === undefined || start === goal || !(weightedTonnes > 0)) return null;
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  const W = weightedTonnes;

  /**
   * Yearly cost of leaving the edge as it is, and of building it at `tier` (Infinity if not allowed).
   * Leaving an edge that is not yet in the network lays new trail, which may not step into an ice or
   * summit cell other than the goal; edges already in the network keep their surface and cost.
   */
  const options = (u: number, v: number, i: number): { leave: number; build: number } => {
    const key = roadEdgeKey(u, v);
    const surface = net.surfaceOfEdge.get(key) ?? 'trail';
    const km = dist[i]! / 1000;
    const newTrail = !net.roadGraph.edges.has(key);
    const leave =
      W * perTonneCost(surface, km, () => trailTerrainFactor(state, net, u, v, i, riverThreshold, goal, newTrail));
    if (SURFACE_RANK[surface] >= SURFACE_RANK[tier] || net.pinnedEdges.has(key)) return { leave, build: Infinity };
    // §6.6: edges on land no polity holds are not paved; they stay at their surface on this line.
    if (!isBuildableAt(state, v, tier)) return { leave, build: Infinity };
    const bc = buildCost(state, u, v, i, tier, riverThreshold);
    return { leave, build: bc + W * km * MODE_COST_PER_TONNE_KM[tier] };
  };

  // Lower bound per km of any edge: leaving it costs at least W × (cheapest surface in the network,
  // trail terrain factors being ≥ 1); building it costs at least the flat build cost plus W × tier.
  let cheapestLeave = MODE_COST_PER_TONNE_KM.trail;
  for (const s of net.surfaceOfEdge.values()) {
    if (MODE_COST_PER_TONNE_KM[s] < cheapestLeave) cheapestLeave = MODE_COST_PER_TONNE_KM[s];
    if (s === 'paved-road') break;
  }
  const minPerKm = Math.min(W * cheapestLeave, BUILD_COST_PER_KM[tier] + W * MODE_COST_PER_TONNE_KM[tier]);

  const current = linkCurrentCost(state, net, link, riverThreshold);
  const found = findMeshPath(
    state,
    start,
    goal,
    net.roadGraph,
    (u, v, i) => {
      const o = options(u, v, i);
      return Math.min(o.leave, o.build);
    },
    {
      minCostPerMeter: minPerKm / 1000,
      maxRawMeters: UPGRADE_SEARCH_BOUND_RATIO * current.lengthKm * 1000,
      scratch: scratchFor(state),
    },
  );
  if (!found) return null;

  // Two variants of the found line (ruling 13b): the per-edge optimum the search chose, and
  // build-through, which builds every edge it can. Each pays break-of-load at its surface changes
  // (ruling 13a); the cheaper total (build + travel + changes) wins, the per-edge optimum on ties.
  interface EdgeEval {
    u: number;
    v: number;
    surface: RoadSurface;
    leave: number;
    build: number;
    buildCost: number;
    km: number;
  }
  const evals: EdgeEval[] = [];
  for (let k = 0; k < found.path.length - 1; k++) {
    const u = found.path[k]!;
    const v = found.path[k + 1]!;
    const i = halfEdgeIndex(state, u, v);
    const o = options(u, v, i);
    evals.push({
      u,
      v,
      surface: surfaceOf(net, u, v),
      leave: o.leave,
      build: o.build,
      buildCost: Number.isFinite(o.build) ? buildCost(state, u, v, i, tier, riverThreshold) : Infinity,
      km: dist[i]! / 1000,
    });
  }
  const variant = (buildIt: (e: EdgeEval) => boolean) => {
    const builtEdges: Array<[number, number]> = [];
    const buildCostByPolity = new Map<number, number>();
    const surfaces: RoadSurface[] = [];
    let travel = 0;
    let build = 0;
    for (const e of evals) {
      if (buildIt(e)) {
        builtEdges.push([e.u, e.v]);
        const polity = state.cells.polityId[e.v]!;
        buildCostByPolity.set(polity, (buildCostByPolity.get(polity) ?? 0) + e.buildCost);
        build += e.buildCost;
        travel += W * e.km * MODE_COST_PER_TONNE_KM[tier];
        surfaces.push(tier);
      } else {
        travel += e.leave;
        surfaces.push(e.surface);
      }
    }
    travel += W * surfaceChangesPerTonne(surfaces);
    return { builtEdges, buildCostByPolity, travel, total: build + travel };
  };
  const perEdge = variant((e) => e.build < e.leave);
  const through = variant((e) => Number.isFinite(e.build));
  const chosen = through.total < perEdge.total ? through : perEdge;

  return {
    cells: found.path,
    builtEdges: chosen.builtEdges,
    candidate: {
      linkId: link.id,
      tier,
      statusQuoCost: W * current.perTonne,
      newTravelCost: chosen.travel,
      buildCostByPolity: chosen.buildCostByPolity,
    },
  };
}

// ---------------------------------------------------------------------------
// Upgrade gate: a true bound, not a heuristic
// ---------------------------------------------------------------------------

/**
 * Per cell, the lowest weighted tonnage at which building some half-edge into it at `tier` could be
 * cheaper than leaving it as trail: min over half-edges u→c of buildCost / (km × (F − tier mode) +
 * 2 × the largest surface-change cost), since building one edge removes at most the two surface
 * changes at its ends (so this bounds the build-through variant too); F being the
 * trail terrain factor (≥ 1, no reuse discount, no goal exemption, so never lower than the search sees).
 * A cell a new trail may not enter (ice, summit) but a road may is 0. An edge already at a better
 * surface than trail has a higher break-even than this, so the value is a lower bound for every edge.
 */
const MAX_CHANGE_COST = Math.max(SURFACE_CHANGE_COST.trailRoad, SURFACE_CHANGE_COST.cartPaved);
// These caches hang off the route spatial cache, which is rebuilt whenever the mesh geometry changes
// (rescale and rotate remap a state in place and regenerate its routes).
type SpatialKey = ReturnType<typeof getRouteSpatialCache>;
const breakEvenByState = new WeakMap<SpatialKey, Map<string, Float64Array>>();
function breakEvenTonnes(state: WorldState, tier: 'unpaved-road' | 'paved-road', riverThreshold: number): Float64Array {
  const spatialKey = getRouteSpatialCache(state);
  let byKey = breakEvenByState.get(spatialKey);
  if (!byKey) {
    byKey = new Map();
    breakEvenByState.set(spatialKey, byKey);
  }
  const key = `${tier}:${riverThreshold}`;
  let out = byKey.get(key);
  if (out) return out;
  const { mesh } = state;
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  out = new Float64Array(mesh.cellCount).fill(Infinity);
  const tierMode = MODE_COST_PER_TONNE_KM[tier];
  for (let u = 0; u < mesh.cellCount; u++) {
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (!isBuildableAt(state, v, tier)) continue;
      const bc = buildCost(state, u, v, i, tier, riverThreshold);
      if (!Number.isFinite(bc)) continue;
      const km = dist[i]! / 1000;
      // Building an edge can also remove at most the two surface changes at its ends. A cell a new
      // trail may not enter (ice is unbuildable anyway, so this means a summit) has break-even 0 on
      // purpose: an existing trail into a summit cell pays TRAIL_SUMMIT_FACTOR, which makes it slow,
      // but a graded road within the ruling grade does not, so building there can pay at any tonnage.
      const w = isTrailForbiddenCell(state, v)
        ? 0
        : bc / (km * (trailCostPerMeter(state, u, v, i, riverThreshold) - tierMode) + 2 * MAX_CHANGE_COST);
      if (w < out[v]!) out[v] = w;
    }
  }
  byKey.set(key, out);
  return out;
}

/**
 * The lowest break-even tonnage of any cell an upgrade search for `link` may reach: the cells c with
 * dist(start, c) + 0.985 × dist(c, goal) ≤ the search's raw-length bound (findMeshPath's own prune),
 * with a little slack for float rounding. Cached per link, tier and bound.
 */
const regionByState = new WeakMap<SpatialKey, Map<string, number>>();
const latIndexByState = new WeakMap<SpatialKey, { cells: Int32Array; lat: Float64Array }>();
/** Cell ids sorted by latitude (ties by id), with their latitudes, for band scans. */
function cellsByLatitude(state: WorldState): { cells: Int32Array; lat: Float64Array } {
  const spatialKey = getRouteSpatialCache(state);
  let idx = latIndexByState.get(spatialKey);
  if (idx) return idx;
  const { mesh } = state;
  const order = Array.from({ length: mesh.cellCount }, (_, c) => c).sort(
    (a, b) => mesh.cellLat[a]! - mesh.cellLat[b]! || a - b,
  );
  idx = { cells: Int32Array.from(order), lat: Float64Array.from(order, (c) => mesh.cellLat[c]!) };
  latIndexByState.set(spatialKey, idx);
  return idx;
}
/** First index whose value is ≥ x in an ascending array. */
function lowerBound(arr: Float64Array, x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function regionBreakEven(
  state: WorldState,
  link: LandLink,
  tier: 'unpaved-road' | 'paved-road',
  maxRawMeters: number,
  riverThreshold: number,
): number {
  const spatialKey = getRouteSpatialCache(state);
  let cache = regionByState.get(spatialKey);
  if (!cache) {
    cache = new Map();
    regionByState.set(spatialKey, cache);
  }
  const start = link.cells[0]!;
  const goal = link.cells[link.cells.length - 1]!;
  const key = `${start}:${goal}:${tier}:${maxRawMeters}:${riverThreshold}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const { mesh, meta } = state;
  const R = meta.planetRadiusMeters;
  const limit = maxRawMeters * 1.001 + 1;
  const sLon = mesh.cellLon[start]!;
  const sLat = mesh.cellLat[start]!;
  const gLon = mesh.cellLon[goal]!;
  const gLat = mesh.cellLat[goal]!;
  const latSpanDeg = ((limit / R) * 180) / Math.PI;
  const be = breakEvenTonnes(state, tier, riverThreshold);
  const byLat = cellsByLatitude(state);
  let min = Infinity;
  // Only cells within the latitude band can be within `limit` of the start.
  for (let k = lowerBound(byLat.lat, sLat - latSpanDeg); k < byLat.lat.length; k++) {
    const lat = byLat.lat[k]!;
    if (lat > sLat + latSpanDeg) break;
    const c = byLat.cells[k]!;
    if (be[c]! >= min) continue;
    const lon = mesh.cellLon[c]!;
    const d = haversineMeters(sLon, sLat, lon, lat, R) + 0.985 * haversineMeters(lon, lat, gLon, gLat, R);
    if (d <= limit) min = be[c]!;
  }
  cache.set(key, min);
  return min;
}

/**
 * True when no line the search for `link` could find builds any edge in either variant: on every edge
 * it may reach, building at `tier` costs more than leaving it even after crediting the two surface
 * changes the build could remove, so the per-edge optimum builds nothing and build-through costs more
 * than it. Exact, not an estimate: skipping such a link changes no decision.
 */
export function noEdgeCanPay(
  state: WorldState,
  net: LandNetwork,
  link: LandLink,
  tier: 'unpaved-road' | 'paved-road',
  weightedTonnes: number,
  riverThreshold: number,
): boolean {
  if (!(weightedTonnes > 0)) return true;
  const maxRaw = UPGRADE_SEARCH_BOUND_RATIO * linkCurrentCost(state, net, link, riverThreshold).lengthKm * 1000;
  return weightedTonnes <= regionBreakEven(state, link, tier, maxRaw, riverThreshold);
}

/** §6.6 steps 3–4: add the line, raise built edges to `tier` (never lowering, never pinned), move the link. */
function applyUpgradeLine(
  net: LandNetwork,
  link: LandLink,
  line: { cells: number[]; builtEdges: Array<[number, number]> },
  tier: 'unpaved-road' | 'paved-road',
): void {
  net.roadGraph.addPath(line.cells);
  for (let k = 0; k < line.cells.length - 1; k++) {
    const key = roadEdgeKey(line.cells[k]!, line.cells[k + 1]!);
    if (!net.surfaceOfEdge.has(key)) net.surfaceOfEdge.set(key, 'trail');
  }
  for (const [u, v] of line.builtEdges) {
    const key = roadEdgeKey(u, v);
    if (net.pinnedEdges.has(key)) continue;
    if (SURFACE_RANK[net.surfaceOfEdge.get(key) ?? 'trail'] < SURFACE_RANK[tier]) net.surfaceOfEdge.set(key, tier);
  }
  link.cells = line.cells.slice();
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
  /** Number of upgrade line searches run in each pass. */
  searchesPerPass: number[];
}

/** Capitals of polities that share a border (adjacent cells with different non-zero polityIds), low id first. */
function borderingCapitalPairs(state: WorldState): Array<[number, number]> {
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
  /** Decisions in search order (heaviest link first, ties by link id). */
  decisions: UpgradeDecision[];
  searches: number;
}

/**
 * One pass's cart-road step (§6.6). Links with weight are searched heaviest first (ties by id); each
 * line that pays is applied at once, so later searches see it. A link is skipped only when
 * `noEdgeCanPay` proves the search would build nothing; a line may pay on a short hard stretch, so
 * no whole-link estimate is used.
 */
export function runCartStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): CartStepResult {
  const order = [...net.links]
    .map((link) => ({ link, w: weightByLink.get(link.id) ?? 0 }))
    .filter(({ link, w }) => !noEdgeCanPay(state, net, link, 'unpaved-road', w, riverThreshold))
    .sort((a, b) => b.w - a.w || a.link.id - b.link.id);
  const decisions: UpgradeDecision[] = [];
  let searches = 0;
  for (const { link, w } of order) {
    searches++;
    const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold);
    if (!line || line.builtEdges.length === 0) continue;
    const d = decideCartUpgrades([line.candidate])[0]!;
    decisions.push(d);
    if (d.built) applyUpgradeLine(net, link, line, 'unpaved-road');
  }
  return { decisions, searches };
}

export interface PavedStepResult {
  /** Decisions in funding order. */
  decisions: UpgradeDecision[];
  /** First-look candidates, in link id order, from which the funding order was taken. */
  firstLook: UpgradeCandidate[];
  searches: number;
}

/**
 * One pass's paved step (§6.6, rulings 2–3). Each polity may spend `budgets` (this pass's
 * `pavingBudgets`) minus what `committed` says it has already spent on paving earlier in the run,
 * never below 0. Every weighted link whose search could build an edge gets a first-look line; the
 * candidates are funded in `pavedFundingOrder`, each one re-searched against the network as it now
 * stands and decided alone. Built lines are applied to `net` and their cost added to `committed`.
 * A link gets no first look only when `noEdgeCanPay` proves its search would build nothing.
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
  const linkById = new Map(links.map((l) => [l.id, l]));
  let searches = 0;

  const firstLook: UpgradeCandidate[] = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (noEdgeCanPay(state, net, link, 'paved-road', w, riverThreshold)) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', w, riverThreshold);
    if (!line || line.builtEdges.length === 0) continue;
    firstLook.push(line.candidate);
  }

  const decisions: UpgradeDecision[] = [];
  for (const i of pavedFundingOrder(firstLook)) {
    const link = linkById.get(firstLook[i]!.linkId)!;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', weightByLink.get(link.id)!, riverThreshold);
    if (!line || line.builtEdges.length === 0) continue;
    const d = decidePavedUpgrades([line.candidate], available)[0]!;
    decisions.push(d);
    if (!d.built) continue;
    applyUpgradeLine(net, link, line, 'paved-road');
    for (const [polity, cost] of d.buildCostByPolity) committed.set(polity, (committed.get(polity) ?? 0) + cost);
  }
  return { decisions, firstLook, searches };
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
  const base = computeBasePopulations(state);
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

  const transportFor = (): TransportBuild => buildTransport(net, state, lanes, riverThreshold);

  for (let pass = 0; pass < ECONOMY_PASSES; pass++) {
    let searches = 0;
    goods = computeProductionAndDemand(state, population, prosperity, inputsAvailable);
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

  // Final assignment so traffic matches the final surfaces.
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
    searchesPerPass,
  };
}
