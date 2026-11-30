// `WaterLane`, `trailTerrainFactor`, `perTonneCost`, `surfaceOf`, `scratchByState`, `scratchFor` and what goes with them.
import { MODE_COST_PER_TONNE_KM, SURFACE_CHANGE_COST, type TransportEdge, type TransportGraph } from '../economy-trade.js';
import {
  type LandLink,
  type LandNetwork,
  roadEffectiveKm,
  type RoadSurface,
  TRAIL_REUSE_FACTOR,
  trailCostPerMeter,
} from '../land-network.js';
import { createRouteSearchScratch, getRouteSpatialCache, halfEdgeIndex, roadEdgeKey, type RouteSearchScratch } from '../road-graph.js';
import { TRADE_GOOD_SPECS, TRADE_GOODS, type WorldState } from '@fantasy-maps/core';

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

export const RAW_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'raw');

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
export function trailTerrainFactor(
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
export function perTonneCost(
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

export const surfaceOf = (net: LandNetwork, u: number, v: number): RoadSurface =>
  net.surfaceOfEdge.get(roadEdgeKey(u, v)) ?? 'trail';

const scratchByState = new WeakMap<WorldState, RouteSearchScratch>();

export function scratchFor(state: WorldState): RouteSearchScratch {
  let s = scratchByState.get(state);
  if (!s) {
    s = createRouteSearchScratch(state.mesh.cellCount);
    scratchByState.set(state, s);
  }
  return s;
}

/** Per-tonne break-of-load cost between two consecutive land surfaces (0 when equal). */
export function surfaceChange(a: RoadSurface, b: RoadSurface): number {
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
export function linkCurrentCost(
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

export interface TransportBuild {
  graph: TransportGraph;
  edgesOfLink: Map<number, number[]>;
  /** roadEdgeKey → transport edge id, in chain-discovery order. */
  edgeOfMeshEdge: Map<string, number>;
  /** Transport edge id of each lane (by lane index), or -1 when a settlement is missing. */
  laneEdgeIds: number[];
}

export function buildTransport(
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
