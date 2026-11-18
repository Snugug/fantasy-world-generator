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

  /** Build cost (0 when already at `tier` or better) and per-tonne travel cost of an edge on the upgraded line. */
  const onLine = (u: number, v: number, i: number): { build: number; perTonne: number; surface: RoadSurface } => {
    const key = roadEdgeKey(u, v);
    const surface = net.surfaceOfEdge.get(key);
    if (surface !== undefined && SURFACE_RANK[surface] >= SURFACE_RANK[tier]) {
      return { build: 0, perTonne: perTonneCost(state, u, v, i, surface, () => 1), surface };
    }
    if (net.pinnedEdges.has(key)) return { build: Infinity, perTonne: Infinity, surface: surface ?? 'trail' };
    return {
      build: buildCost(state, u, v, i, tier, riverThreshold),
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
  const statusQuo = W * current.perTonne;
  const found = findMeshPath(
    state,
    start,
    goal,
    net.roadGraph,
    (u, v, i) => {
      const e = onLine(u, v, i);
      return e.build + W * e.perTonne;
    },
    {
      minCostPerMeter: cheapestPerKm / 1000,
      maxRawMeters: UPGRADE_SEARCH_BOUND_RATIO * current.lengthKm * 1000,
      maxCost: force ? Infinity : statusQuo * (1 + 1e-9),
      scratch: scratchFor(state),
    },
  );
  if (!found) return null;

  const ends = endPolities(state, link);
  const builtEdges: Array<[number, number]> = [];
  const buildCostByPolity = new Map<number, number>();
  const surfaces: RoadSurface[] = [];
  let travel = 0;
  for (let k = 0; k < found.path.length - 1; k++) {
    const u = found.path[k]!;
    const v = found.path[k + 1]!;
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
    cells: found.path,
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
 * §6.6 steps 3–4: add the line, raise every edge of it below `tier` to `tier` (pinned edges never
 * change; a line never holds a pinned edge below `tier`), and move the link onto it.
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
  /** The post-road step after the passes (rework E): one entry per bordering capital pair it looked at. */
  postRoads: PostRoadPair[];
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
 * One pass's cart-road step (§6.6). Every link with weight that is not yet cart road or better
 * throughout is searched, heaviest first (ties by id); the decision is one yes/no for the whole link,
 * and a line that pays is applied at once, so later searches see it.
 */
export function runCartStep(
  state: WorldState,
  net: LandNetwork,
  weightByLink: ReadonlyMap<number, number>,
  riverThreshold: number,
): CartStepResult {
  const order = [...net.links]
    .map((link) => ({ link, w: weightByLink.get(link.id) ?? 0 }))
    .filter(({ w }) => w > 0)
    .sort((a, b) => b.w - a.w || a.link.id - b.link.id);
  const decisions: UpgradeDecision[] = [];
  let searches = 0;
  for (const { link, w } of order) {
    if (linkIsAtLeast(net, link, 'unpaved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'unpaved-road', w, riverThreshold);
    if (!line) continue;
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
 * One pass's paved step (§6.6, rulings 2–3, rework D). Each polity may spend `budgets` (this pass's
 * `pavingBudgets`) minus what `committed` says it has already spent on paving earlier in the run,
 * never below 0. Every weighted link not yet paved throughout gets a first-look line; the candidates
 * are funded in `pavedFundingOrder`, but a link may be paved only while one of its end settlements is
 * a capital or provincial seat or already on a paved road (paving grows outward from the state's
 * seats). After each link is paved the order is scanned again from the top, so links it made eligible
 * are funded in the same pass. Each candidate is re-searched against the network as it now stands and
 * decided alone; built lines are applied to `net` and what each polity paid is added to `committed`.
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
  const settlementById = new Map(state.settlements.map((s) => [s.id, s]));
  let searches = 0;

  const firstLook: UpgradeCandidate[] = [];
  for (const link of links) {
    const w = weightByLink.get(link.id) ?? 0;
    if (!(w > 0) || linkIsAtLeast(net, link, 'paved-road')) continue;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', w, riverThreshold);
    if (line) firstLook.push(line.candidate);
  }

  const eligible = (link: LandLink): boolean => {
    for (const id of [link.fromSettlementId, link.toSettlementId]) {
      const s = settlementById.get(id);
      if (s && (isSeat(s) || onPavedRoad(net, s.cellId))) return true;
    }
    return false;
  };

  const decisions: UpgradeDecision[] = [];
  const order = pavedFundingOrder(firstLook);
  const tried = new Uint8Array(firstLook.length);
  for (;;) {
    const i = order.find((j) => !tried[j] && eligible(linkById.get(firstLook[j]!.linkId)!));
    if (i === undefined) break;
    tried[i] = 1;
    const link = linkById.get(firstLook[i]!.linkId)!;
    searches++;
    const line = findUpgradeLine(state, net, link, 'paved-road', weightByLink.get(link.id)!, riverThreshold);
    if (!line) continue;
    const d = decidePavedUpgrades([line.candidate], available)[0]!;
    decisions.push(d);
    if (!d.built) continue;
    applyUpgradeLine(net, link, line, 'paved-road');
    for (const [polity, cost] of d.paidByPolity ?? d.buildCostByPolity) {
      committed.set(polity, (committed.get(polity) ?? 0) + cost);
    }
  }
  return { decisions, firstLook, searches };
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
      if (linkIsAtLeast(net, link, 'unpaved-road')) continue;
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
