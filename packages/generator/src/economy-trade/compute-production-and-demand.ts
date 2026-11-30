// `computeProductionAndDemand`, `TransportMode`, `TransportEdge`, `TransportGraph`, `TrafficByClass`, `EconSettlement` and what goes with them.
import {
  computeHinterlandScores,
  DEFAULT_PROSPERITY,
  DEMAND_TONNES_PER_CAPITA,
  type GoodTonnes,
  HINTERLAND_LABOUR_CAP,
  type HinterlandScores,
  INPUT_TONNES_PER_OUTPUT,
  MANUFACTURED_GOODS,
  PROSPERITY_DEMAND_BASE,
  RAW_GOODS,
  RAW_YIELD_TONNES_PER_WORKER,
  type SettlementGoods,
  STAPLE_GOODS,
  TONNES_PER_WORKSHOP_WORKER,
  WORKSHOP_SHARE,
} from './compute-hinterland-scores.js';
import { type AdministrativeTier, TRADE_GOOD_SPECS, TRADE_GOODS, type TradeGood, type WorldState } from '@fantasy-maps/core';

/**
 * Tonnes per year of each good a settlement produces, consumes and has left over.
 * An empty `inputsAvailable` map means first pass (own raw output is the only input);
 * an entry for a settlement is used exactly as given.
 */
export function computeProductionAndDemand(
  state: WorldState,
  population: ReadonlyMap<number, number>,
  prosperity: ReadonlyMap<number, number>,
  inputsAvailable: ReadonlyMap<number, GoodTonnes>,
  hinterland: ReadonlyMap<number, HinterlandScores> = computeHinterlandScores(state),
): Map<number, SettlementGoods> {
  const result = new Map<number, SettlementGoods>();
  const firstPass = inputsAvailable.size === 0;

  for (const s of state.settlements) {
    const pop = population.get(s.id) ?? s.population;
    const pros = prosperity.get(s.id) ?? DEFAULT_PROSPERITY;
    const labour = Math.min(pop, HINTERLAND_LABOUR_CAP);
    const hs = hinterland.get(s.id)!;
    const scores = hs.scores;

    const production: GoodTonnes = {};
    const demand: GoodTonnes = {};

    for (const good of RAW_GOODS) {
      const t = (scores[good] ?? 0) * labour * RAW_YIELD_TONNES_PER_WORKER[good];
      if (t > 0) production[good] = t;
    }

    const budget: GoodTonnes = firstPass ? { ...production } : { ...(inputsAvailable.get(s.id) ?? {}) };
    const capacityShare =
      (pop * WORKSHOP_SHARE[s.administrativeTier] * TONNES_PER_WORKSHOP_WORKER) / MANUFACTURED_GOODS.length;
    if (capacityShare > 0) {
      for (const good of MANUFACTURED_GOODS) {
        if (good === 'olive-oil' && !hs.oliveEligible) continue;
        if (good === 'wine' && !hs.wineEligible) continue;
        if (good === 'cider' && !hs.ciderEligible) continue;
        const inputs = TRADE_GOOD_SPECS[good].inputs;
        let out = capacityShare;
        for (const input of inputs) {
          out = Math.min(out, (budget[input] ?? 0) / INPUT_TONNES_PER_OUTPUT);
        }
        if (out <= 0) continue;
        production[good] = out;
        for (const input of inputs) {
          const used = out * INPUT_TONNES_PER_OUTPUT;
          budget[input] = (budget[input] ?? 0) - used;
          demand[input] = (demand[input] ?? 0) + used;
        }
      }
    }

    for (const good of TRADE_GOODS) {
      const scale = STAPLE_GOODS.has(good) ? 1 : PROSPERITY_DEMAND_BASE + pros;
      demand[good] = (demand[good] ?? 0) + pop * DEMAND_TONNES_PER_CAPITA[good] * scale;
    }

    const surplusDeficit: GoodTonnes = {};
    for (const good of TRADE_GOODS) {
      surplusDeficit[good] = (production[good] ?? 0) - (demand[good] ?? 0);
    }
    result.set(s.id, { production, demand, surplusDeficit });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Transport graph, demand pairs and traffic assignment
// ---------------------------------------------------------------------------

export type TransportMode = 'trail' | 'unpaved-road' | 'paved-road' | 'river' | 'sea';

/** Cost per tonne per km of each mode, in trail-km equivalents. */
export const MODE_COST_PER_TONNE_KM: Readonly<Record<TransportMode, number>> = {
  trail: 1,
  'unpaved-road': 0.5,
  'paved-road': 0.33,
  river: 0.15,
  sea: 0.08,
};

/**
 * Per tonne, handling at the quay: charged at every boundary between land and water on a journey,
 * including loading at the origin and unloading at the destination (goods start and end on land).
 * Sets the distance below which neighbours walk rather than sail.
 */
export const PORT_TRANSFER_COST = 150;

/**
 * Per tonne, break of load where a land journey changes road surface: a load is sized for the worst
 * road it must travel, so goods are re-packed where the surface changes. Trail↔road is a full repack
 * between pack animals and wagons; cart↔paved a partial re-load. Ends of a journey pay nothing.
 */
export const SURFACE_CHANGE_COST = { trailRoad: 15, cartPaved: 3 } as const;

/** Maximum delivered cost per tonne a good may travel, by value-to-weight class. */
export const REACH_COST: Readonly<Record<'bulk' | 'medium' | 'high', number>> = {
  bulk: 150,
  medium: 500,
  high: 2500,
};

/**
 * Market traffic between a settlement and its market town (design §4), tonnes per head of the smaller
 * of the two, before the distance factor.
 */
export const MARKET_TONNES_PER_CAPITA = 0.05;

/**
 * Local market traffic between the two settlements at the ends of every trail-web link: neighbours
 * walking to each other (design §4), tonnes per head of the smaller of the two, before the distance
 * factor.
 */
export const NEIGHBOUR_TONNES_PER_CAPITA = 0.06;

/**
 * Market-class traffic (market and neighbour pairs) falls off with the delivered cost between the
 * pair, as local traffic does: tonnes × marketDistanceFactor(cost), where
 * marketDistanceFactor(c) = 1 / (1 + (c / MARKET_REFERENCE_COST)^MARKET_DECAY_EXPONENT).
 * At MARKET_REFERENCE_COST (per-tonne cost, in trail-km equivalents) half the tonnage remains.
 */
export const MARKET_REFERENCE_COST = 150;

export const MARKET_DECAY_EXPONENT = 2;

export const STATE_TONNES_PER_CAPITA = 0.015;

export const STATE_TIER_MULT = { capital: 0, provincial: 3, municipal: 1.5, none: 1 } as const;

/**
 * State traffic between the capitals of bordering polities (couriers, embassies, tribute, garrison
 * exchange), tonnes per head of the geometric mean of the two capitals' populations. Raised from
 * 0.08 to 0.2 with whole-link paving (roads rework): a capital-to-capital line is now paved only
 * where every link of it pays on its own traffic.
 */
export const BORDER_CAPITAL_TONNES_PER_CAPITA = 0.2;

/** Share of tonnes passing straight through a settlement that count toward its throughput. */
export const PASS_THROUGH_THROUGHPUT_SHARE = 0.25;

/** Weight of tonnes switching between land and water at a settlement in its throughput. */
export const MODE_CHANGE_THROUGHPUT_WEIGHT = 2;

/** Shipments and demand below this many tonnes are dropped. */
export const MIN_SHIPMENT_TONNES = 1e-9;

export interface TransportEdge {
  id: number;
  a: number;
  b: number;
  lengthKm: number;
  mode: TransportMode;
}

/** Nodes are dense indices. Settlements and road junctions are nodes. */
export interface TransportGraph {
  nodeCount: number;
  edges: TransportEdge[];
  nodeOfSettlement: Map<number, number>;
}

export interface TrafficByClass {
  market: number;
  goods: number;
  state: number;
}

export interface EconSettlement {
  id: number;
  polityId: number;
  tier: AdministrativeTier;
  population: number;
  goods: SettlementGoods;
}

export interface DemandPair {
  fromId: number;
  toId: number;
  tonnes: number;
  cls: keyof TrafficByClass;
  good?: TradeGood;
}

export const isWater = (mode: TransportMode): boolean => mode === 'river' || mode === 'sea';

/**
 * Each node's edges, in the order of `graph.edges`: node `n`'s are entries `start[n]` to
 * `start[n + 1]`, each with what a search reads of the edge.
 */
export interface Adjacency {
  start: Int32Array;
  /** The edge's id. */
  edge: Int32Array;
  /** The node at the edge's other end. */
  other: Int32Array;
  /** The edge's class (see CLASS_OF_MODE). */
  cls: Uint8Array;
  /** Per-tonne cost of travelling the edge: its length times its mode's cost per tonne-km. */
  cost: Float64Array;
}

export function buildAdjacency(graph: TransportGraph): Adjacency {
  const byNode: number[][] = Array.from({ length: graph.nodeCount }, () => []);
  for (const e of graph.edges) {
    byNode[e.a]!.push(e.id);
    if (e.b !== e.a) byNode[e.b]!.push(e.id);
  }
  const start = new Int32Array(graph.nodeCount + 1);
  for (let n = 0; n < graph.nodeCount; n++) start[n + 1] = start[n]! + byNode[n]!.length;
  const total = start[graph.nodeCount]!;
  const edge = new Int32Array(total);
  const other = new Int32Array(total);
  const cls = new Uint8Array(total);
  const cost = new Float64Array(total);
  for (let n = 0, i = 0; n < graph.nodeCount; n++) {
    for (const eid of byNode[n]!) {
      const e = graph.edges[eid]!;
      edge[i] = eid;
      other[i] = e.a === n ? e.b : e.a;
      cls[i] = CLASS_OF_MODE[e.mode];
      cost[i] = e.lengthKm * MODE_COST_PER_TONNE_KM[e.mode];
      i++;
    }
  }
  return { start, edge, other, cls, cost };
}

/** Surface class of a transport edge: 0 trail, 1 cart road, 2 paved road, 3 water. */
const CLASS_OF_MODE: Readonly<Record<TransportMode, number>> = {
  trail: 0,
  'unpaved-road': 1,
  'paved-road': 2,
  river: 3,
  sea: 3,
};

export const WATER_CLASS = 3;

export const CLASSES = 4;

/**
 * Per-tonne cost of arriving on class `a` and leaving on class `b`: nothing for the same class,
 * PORT_TRANSFER_COST between land and water, SURFACE_CHANGE_COST between land surfaces.
 */
function classChangeCost(a: number, b: number): number {
  if (a === b) return 0;
  if (a === WATER_CLASS || b === WATER_CLASS) return PORT_TRANSFER_COST;
  return a === 0 || b === 0 ? SURFACE_CHANGE_COST.trailRoad : SURFACE_CHANGE_COST.cartPaved;
}

/** `classChangeCost(a, b)` at `a * CLASSES + b`. */
export const CLASS_CHANGE_COST = new Float64Array(CLASSES * CLASSES);

for (let a = 0; a < CLASSES; a++) for (let b = 0; b < CLASSES; b++) CLASS_CHANGE_COST[a * CLASSES + b] = classChangeCost(a, b);

export interface ShortestPaths {
  /** Indexed by state = node * 4 + class of the arriving edge (see CLASS_OF_MODE). */
  dist: Float64Array;
  prevState: Int32Array;
  prevEdge: Int32Array;
  /** 1 where the best path to the state uses a water edge. */
  usedWater: Uint8Array;
}
