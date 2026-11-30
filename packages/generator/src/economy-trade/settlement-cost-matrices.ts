// `shortestPaths`, `bestEnd`, `TransportPaths`, `routeFor`, `settlementCostMatrices`, `settlementCostMatrix` and what goes with them.
import { MinHeap } from '../min-heap.js';
import {
  type Adjacency,
  buildAdjacency,
  CLASS_CHANGE_COST,
  CLASSES,
  MARKET_DECAY_EXPONENT,
  MARKET_REFERENCE_COST,
  PORT_TRANSFER_COST,
  type ShortestPaths,
  type TrafficByClass,
  type TransportGraph,
  WATER_CLASS,
} from './compute-production-and-demand.js';

/**
 * Dijkstra over (node, class of the arriving edge) states. Goods start in the settlement, on land,
 * on whatever land surface the first leg uses, so the three land start states are free; boarding a
 * ship at the origin and every later change of class pay `classChangeCost`. Unloading at the
 * destination is charged by `bestEnd`. With `landOnly`, water edges are not used at all.
 */
function shortestPaths(graph: TransportGraph, adj: Adjacency, source: number, landOnly: boolean): ShortestPaths {
  const n = graph.nodeCount * CLASSES;
  const dist = new Float64Array(n).fill(Infinity);
  const prevState = new Int32Array(n).fill(-1);
  const prevEdge = new Int32Array(n).fill(-1);
  const usedWater = new Uint8Array(n);
  const heap = new MinHeap();
  for (let c = 0; c < WATER_CLASS; c++) {
    dist[source * CLASSES + c] = 0;
    heap.push(source * CLASSES + c, 0);
  }
  const { start, edge, other, cls: clsOf, cost } = adj;
  for (;;) {
    const key = heap.peekKey();
    const state = heap.popId();
    if (state < 0) break;
    if (key > dist[state]!) continue;
    const node = (state / CLASSES) | 0;
    const cls = state - node * CLASSES;
    const end = start[node + 1]!;
    for (let i = start[node]!; i < end; i++) {
      const edgeCls = clsOf[i]!;
      if (landOnly && edgeCls === WATER_CLASS) continue;
      const next = other[i]! * CLASSES + edgeCls;
      const nd = key + cost[i]! + CLASS_CHANGE_COST[cls * CLASSES + edgeCls]!;
      if (nd < dist[next]!) {
        dist[next] = nd;
        prevState[next] = state;
        prevEdge[next] = edge[i]!;
        usedWater[next] = edgeCls === WATER_CLASS ? 1 : usedWater[state]!;
        heap.push(next, nd);
      }
    }
  }
  return { dist, prevState, prevEdge, usedWater };
}

/**
 * Cheapest way to finish at `node` with the goods back on land: arriving by water pays
 * PORT_TRANSFER_COST for unloading at the quay; arriving on any land surface pays nothing more.
 * Returns the arrival state (lowest class on ties) and the total cost.
 */
function bestEnd(sp: ShortestPaths, node: number): { state: number; cost: number } {
  let state = node * CLASSES;
  let cost = sp.dist[state]!;
  for (let c = 1; c < CLASSES; c++) {
    const v = sp.dist[node * CLASSES + c]! + (c === WATER_CLASS ? PORT_TRANSFER_COST : 0);
    if (v < cost) {
      cost = v;
      state = node * CLASSES + c;
    }
  }
  return { state, cost };
}

/**
 * Shortest-path searches over one transport graph, run once per (source node, land-only or not) and
 * kept, so the cost matrices and the first assignment over the same graph share them.
 */
export class TransportPaths {
  readonly graph: TransportGraph;
  private readonly adj: Adjacency;
  private readonly cache = new Map<number, ShortestPaths>();
  constructor(graph: TransportGraph) {
    this.graph = graph;
    this.adj = buildAdjacency(graph);
  }
  /** Searches from `node`, over land and water or (`landOnly`) over land alone. */
  from(node: number, landOnly: boolean): ShortestPaths {
    const key = node * 2 + (landOnly ? 1 : 0);
    let sp = this.cache.get(key);
    if (!sp) {
      sp = shortestPaths(this.graph, this.adj, node, landOnly);
      this.cache.set(key, sp);
    }
    return sp;
  }
}

/**
 * The search a pair of class `cls` is routed by, and its arrival at `to`: market-class traffic
 * (villagers and small producers, design §4) goes over land whenever a land path exists and by water
 * only when none does; goods and state traffic take the cheapest of land and water. When the cheapest
 * path over land and water uses no water it is also the cheapest land path, so the land-only search
 * runs only when it does.
 */
export function routeFor(
  paths: TransportPaths,
  cls: keyof TrafficByClass,
  from: number,
  to: number,
): { sp: ShortestPaths; end: { state: number; cost: number } } {
  const sp = paths.from(from, false);
  const end = bestEnd(sp, to);
  if (cls !== 'market' || !Number.isFinite(end.cost) || sp.usedWater[end.state] === 0) return { sp, end };
  const land = paths.from(from, true);
  const byLand = bestEnd(land, to);
  return Number.isFinite(byLand.cost) ? { sp: land, end: byLand } : { sp, end };
}

/**
 * Per-tonne cost between settlements, indexed by position in `settlementIds`, for each class's way
 * of travelling (Infinity if unreachable):
 * - `goods`: the cheapest over land and water (goods and state traffic are routed this way). Every
 *   boundary between land and water, including loading at the origin and unloading at the
 *   destination, adds PORT_TRANSFER_COST; every change of land surface mid-journey adds
 *   SURFACE_CHANGE_COST.
 * - `market`: the land-only cost where a land path exists, else the `goods` cost, because that is
 *   how market-class traffic is routed (`assignTraffic`).
 */
export function settlementCostMatrices(
  graph: TransportGraph,
  settlementIds: readonly number[],
  paths: TransportPaths = new TransportPaths(graph),
): { goods: Float64Array[]; market: Float64Array[] } {
  const nodes = settlementIds.map((id) => graph.nodeOfSettlement.get(id));
  const goods: Float64Array[] = [];
  const market: Float64Array[] = [];
  nodes.forEach((from, i) => {
    const g = new Float64Array(settlementIds.length).fill(Infinity);
    const m = new Float64Array(settlementIds.length).fill(Infinity);
    goods.push(g);
    market.push(m);
    if (from === undefined) return;
    const all = paths.from(from, false);
    // The land-only search runs only if some cheapest path from here uses water (see routeFor).
    let land: ShortestPaths | undefined;
    nodes.forEach((to, j) => {
      if (to === undefined) return;
      if (i === j) {
        g[j] = 0;
        m[j] = 0;
        return;
      }
      const end = bestEnd(all, to);
      g[j] = end.cost;
      if (!Number.isFinite(end.cost) || all.usedWater[end.state] === 0) {
        m[j] = end.cost;
        return;
      }
      land ??= paths.from(from, true);
      const byLand = bestEnd(land, to).cost;
      m[j] = Number.isFinite(byLand) ? byLand : end.cost;
    });
  });
  return { goods, market };
}

/** The `goods` matrix of `settlementCostMatrices`: the cheapest per-tonne cost over land and water. */
export function settlementCostMatrix(graph: TransportGraph, settlementIds: readonly number[]): Float64Array[] {
  return settlementCostMatrices(graph, settlementIds).goods;
}

/** Share of market-class tonnage that travels at per-tonne delivered cost `cost` (see MARKET_REFERENCE_COST). */
export function marketDistanceFactor(cost: number): number {
  if (!(cost > 0)) return 1;
  return 1 / (1 + Math.pow(cost / MARKET_REFERENCE_COST, MARKET_DECAY_EXPONENT));
}
