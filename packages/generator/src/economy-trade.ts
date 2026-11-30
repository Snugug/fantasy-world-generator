import {
  BIOMES,
  createPrng,
  TRADE_GOOD_SPECS,
  TRADE_GOODS,
  type AdministrativeTier,
  type TradeGood,
  type WorldState,
} from '@fantasy-maps/core';
import { computeSettlementCommodityProfiles } from './rail.js';
import { MinHeap } from './min-heap.js';
import { collectSettlementHinterland, computeDryLandComponents } from './road-graph.js';

export type GoodTonnes = Partial<Record<TradeGood, number>>;

export interface SettlementGoods {
  production: GoodTonnes;
  demand: GoodTonnes;
  surplusDeficit: GoodTonnes;
}

/** Inclusive base-population range per administrative tier. */
export const BASE_POPULATION_RANGE: Readonly<Record<AdministrativeTier, readonly [number, number]>> = {
  capital: [22_000, 85_000],
  provincial: [8_000, 24_000],
  municipal: [2_200, 9_000],
  none: [250, 2_100],
};
export const POPULATION_FOOD_WEIGHT = 0.7;
export const POPULATION_SEED_WEIGHT = 0.3;
/** Weights of grain, maritime and livestock hinterland scores in the 0..1 food score. */
export const FOOD_SCORE_WEIGHTS = { grain: 0.75, maritime: 0.25, livestock: 0.1 } as const;

/** Annual consumption in tonnes per head. */
export const DEMAND_TONNES_PER_CAPITA: Readonly<Record<TradeGood, number>> = {
  grain: 0.25,
  fish: 0.02,
  livestock: 0.03,
  dairy: 0.0004,
  fruit: 0.0004,
  salt: 0.005,
  timber: 0.15,
  stone: 0.05,
  ore: 0.01,
  gems: 0.00012,
  wool: 0.004,
  spices: 0.0002,
  textiles: 0.003,
  metalware: 0.004,
  pottery: 0.006,
  leatherwork: 0.002,
  spirits: 0.01,
  cider: 0.0002,
  wine: 0.0002,
  'olive-oil': 0.00015,
  glassware: 0.0005,
  paper: 0.0002,
};

/** Goods whose demand does not scale with prosperity. */
export const STAPLE_GOODS: ReadonlySet<TradeGood> = new Set<TradeGood>(['grain', 'fish', 'salt', 'timber']);
export const PROSPERITY_DEMAND_BASE = 0.5;
export const DEFAULT_PROSPERITY = 0.5;

export const HINTERLAND_LABOUR_CAP = 6_000;

/** Tonnes per labourer per year at hinterland score 1. */
export const RAW_YIELD_TONNES_PER_WORKER: Readonly<Record<TradeGood, number>> = {
  grain: 0.6,
  fish: 0.15,
  livestock: 0.08,
  dairy: 0.0016,
  fruit: 0.002,
  salt: 0.05,
  timber: 0.4,
  stone: 0.15,
  ore: 0.06,
  gems: 0.0018,
  wool: 0.02,
  spices: 0.003,
  textiles: 0,
  metalware: 0,
  pottery: 0,
  leatherwork: 0,
  spirits: 0,
  cider: 0,
  wine: 0,
  'olive-oil': 0,
  glassware: 0,
  paper: 0,
};

export const STONE_MINING_MULTIPLIER = 1.5;
export const STONE_MIN_ELEVATION_M = 300;
export const WOOL_LIVESTOCK_FRACTION = 0.3;
export const SALT_BIOMES: ReadonlySet<string> = new Set(['desert', 'mediterranean-scrub', 'savanna']);
export const WOOL_BIOMES: ReadonlySet<string> = new Set(['temperate-grassland', 'tundra', 'alpine']);
export const SPICE_BIOMES: ReadonlySet<string> = new Set(['tropical-rainforest', 'tropical-seasonal-forest']);
/** Pasture quality per biome, matching the livestock score in rail.ts. */
const WOOL_PASTURE: Readonly<Record<string, number>> = {
  'temperate-grassland': 0.85,
  tundra: 0.35,
  alpine: 0.12,
};
/** Orchard, vineyard, olive, citrus, and grove suitability per biome. */
const FRUIT_ORCHARD_SCORE: Readonly<Record<string, number>> = {
  'mediterranean-scrub': 0.92,
  'temperate-deciduous-forest': 0.62,
  'temperate-rainforest': 0.46,
  'tropical-seasonal-forest': 0.78,
  'tropical-rainforest': 0.65,
  savanna: 0.22,
};
/** Dairy cattle, sheep, and goat milk/cheese suitability per biome. */
const DAIRY_PASTURE_SCORE: Readonly<Record<string, number>> = {
  'temperate-grassland': 0.88,
  'temperate-deciduous-forest': 0.56,
  'temperate-rainforest': 0.62,
  'mediterranean-scrub': 0.42,
  savanna: 0.48,
  alpine: 0.52,
  wetland: 0.34,
  tundra: 0.18,
};

export const WORKSHOP_SHARE: Readonly<Record<AdministrativeTier, number>> = {
  none: 0,
  municipal: 0.1,
  provincial: 0.12,
  capital: 0.15,
};
/** Per-worker nominal capacity across all manufactured sectors (scaled from 1.5 across 7 sectors to 10 sectors so the 6 core crafts keep their calibrated 1.5/7 rate while the 4 climate-gated beverage/oil goods share one slot). */
export const TONNES_PER_WORKSHOP_WORKER = (1.5 * 10) / 7;
export const INPUT_TONNES_PER_OUTPUT = 1.5;

const MANUFACTURED_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'manufactured');
const RAW_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'raw');

export interface HinterlandScores {
  scores: Partial<Record<TradeGood, number>>;
  food: number;
  /** Regional agricultural manufacturing climate flags. */
  oliveEligible: boolean;
  wineEligible: boolean;
  ciderEligible: boolean;
}

/**
 * Per settlement, the 0..1 hinterland score of each raw good and the food score. Depends only on the
 * terrain and the settlements' cells, so one run of the road economy computes it once.
 */
export function computeHinterlandScores(state: WorldState): Map<number, HinterlandScores> {
  const { mesh, cells, settlements } = state;
  const landComp = computeDryLandComponents(state);
  const profiles = computeSettlementCommodityProfiles(state, landComp);
  const cultureStyleById = new Map(state.cultures.map((c) => [c.id, c.architecturalStyle]));
  const out = new Map<number, HinterlandScores>();

  for (const s of settlements) {
    const p = profiles.get(s.id)!;
    const { ring } = collectSettlementHinterland(state, landComp, s.cellId);
    const n = Math.max(1, ring.size);
    let highShare = 0;
    let saltShare = 0;
    let woolAcc = 0;
    let spiceShare = 0;
    let fruitAcc = 0;
    let dairyAcc = 0;
    let gemVeins = 0;
    let medCells = 0;
    let wineCells = 0;
    let ciderCells = 0;
    const hasSeismic = Boolean(cells.seismicHazard && cells.seismicHazard.length === mesh.cellCount);
    const style = cultureStyleById.get(s.cultureId);
    for (const c of ring) {
      const biome = BIOMES[cells.biomeId[c]!]!;
      const elev = cells.elevationMeters[c]!;
      const temp = cells.tempMeanC[c] ?? 12;
      const precip = cells.precipMm[c] ?? 700;
      const seismic = hasSeismic ? (cells.seismicHazard![c] ?? 0) : 0;
      if (elev > STONE_MIN_ELEVATION_M) highShare++;
      if ((seismic >= 110 && elev >= 500) || elev >= 1150) {
        gemVeins += 1;
      } else if (elev >= 600 && (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest' || biome === 'savanna' || biome === 'desert')) {
        gemVeins += 0.55;
      }
      if (SALT_BIOMES.has(biome)) {
        let wet = false;
        const cs = mesh.cellNeighborOffsets[c]!;
        const ce = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = cs; k < ce && !wet; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          // Open sea, or a lake in arid country (a terminal salt lake).
          wet = cells.waterbodyId[nb] === 0 || BIOMES[cells.biomeId[nb]!] === 'lake';
        }
        if (wet) saltShare++;
      }
      woolAcc += WOOL_PASTURE[biome] ?? 0;
      dairyAcc += DAIRY_PASTURE_SCORE[biome] ?? 0;
      if (biome === 'desert' && (cells.runoffFlux[c] ?? 0) >= 4) {
        fruitAcc += 0.55;
      } else {
        fruitAcc += FRUIT_ORCHARD_SCORE[biome] ?? 0;
      }
      if (SPICE_BIOMES.has(biome)) spiceShare++;
      if (biome === 'mediterranean-scrub' || (temp >= 14.5 && precip <= 920 && biome !== 'desert' && biome !== 'tundra')) {
        medCells++;
      }
      if (
        biome === 'mediterranean-scrub' ||
        (temp >= 10.5 && temp <= 24.5 && precip <= 1250 && biome !== 'desert' && biome !== 'tundra' && biome !== 'alpine' && biome !== 'boreal-forest')
      ) {
        wineCells++;
      }
      if (
        temp >= 3.5 &&
        temp <= 15.5 &&
        (biome === 'temperate-deciduous-forest' || biome === 'temperate-rainforest' || biome === 'boreal-forest' || biome === 'temperate-grassland')
      ) {
        ciderCells++;
      }
    }
    const oreScore = p.miningScore;
    // Rare gem deposits occur only in geologically active/highland mining districts (with deterministic rarity gate)
    const gemSeedRoll = createPrng((s.citySeed ^ 0x51a7b9d3) >>> 0).next();
    const gemsScore =
      gemVeins > 0 && (gemVeins / n >= 0.12 || (oreScore >= 0.45 && gemSeedRoll < 0.35))
        ? Math.min(1, (gemVeins / n) * 1.15 * (0.5 + 0.5 * gemSeedRoll))
        : 0;
    const oliveEligible =
      medCells > 0 ||
      ((style === 'greco-roman' || style === 'islamic-persianate') && (cells.tempMeanC[s.cellId] ?? 12) >= 11.5);
    const wineEligible = oliveEligible || wineCells >= Math.max(1, Math.floor(n * 0.2));
    const ciderEligible = ciderCells >= Math.max(1, Math.floor(n * 0.25));
    const scores: Partial<Record<TradeGood, number>> = {
      grain: p.grainScore,
      timber: p.timberScore,
      ore: oreScore,
      gems: gemsScore,
      livestock: p.livestockScore,
      dairy: dairyAcc / n,
      fruit: fruitAcc / n,
      fish: p.maritimeScore,
      stone: oreScore * STONE_MINING_MULTIPLIER * (highShare / n),
      salt: saltShare / n,
      wool: WOOL_LIVESTOCK_FRACTION * (woolAcc / n),
      spices: spiceShare / n,
    };
    const food = Math.min(1, Math.max(0, FOOD_SCORE_WEIGHTS.grain * p.grainScore +
          FOOD_SCORE_WEIGHTS.maritime * p.maritimeScore +
          FOOD_SCORE_WEIGHTS.livestock * p.livestockScore));
    out.set(s.id, { scores, food, oliveEligible, wineEligible, ciderEligible });
  }
  return out;
}

/**
 * Base population before any road exists. Position in the tier range =
 * 0.7 * food score + 0.3 * the settlement's own seeded draw. Pinned settlements keep theirs.
 */
export function computeBasePopulations(
  state: WorldState,
  hinterland: ReadonlyMap<number, HinterlandScores> = computeHinterlandScores(state),
): Map<number, number> {
  const pop = new Map<number, number>();
  for (const s of state.settlements) {
    if (s.pinned) {
      pop.set(s.id, s.population);
      continue;
    }
    const [lo, hi] = BASE_POPULATION_RANGE[s.administrativeTier];
    const pos = Math.min(
      1,
      POPULATION_FOOD_WEIGHT * hinterland.get(s.id)!.food +
        POPULATION_SEED_WEIGHT * createPrng(s.citySeed).next(),
    );
    pop.set(s.id, Math.round(lo + pos * (hi - lo)));
  }
  return pop;
}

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

const isWater = (mode: TransportMode): boolean => mode === 'river' || mode === 'sea';

/**
 * Each node's edges, in the order of `graph.edges`: node `n`'s are entries `start[n]` to
 * `start[n + 1]`, each with what a search reads of the edge.
 */
interface Adjacency {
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

function buildAdjacency(graph: TransportGraph): Adjacency {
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
const WATER_CLASS = 3;
const CLASSES = 4;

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
const CLASS_CHANGE_COST = new Float64Array(CLASSES * CLASSES);
for (let a = 0; a < CLASSES; a++) for (let b = 0; b < CLASSES; b++) CLASS_CHANGE_COST[a * CLASSES + b] = classChangeCost(a, b);

interface ShortestPaths {
  /** Indexed by state = node * 4 + class of the arriving edge (see CLASS_OF_MODE). */
  dist: Float64Array;
  prevState: Int32Array;
  prevEdge: Int32Array;
  /** 1 where the best path to the state uses a water edge. */
  usedWater: Uint8Array;
}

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
function routeFor(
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

/**
 * Demand pairs for one pass. `cost` is the goods-class cost (cheapest over land and water), used for
 * goods; `marketCost` is how market-class traffic travels (see `settlementCostMatrices`), used to
 * choose each settlement's market town and to size market and neighbour tonnage. State pairs need no
 * cost: their partners are fixed.
 */
export function buildDemand(
  settlements: readonly EconSettlement[],
  cost: (fromId: number, toId: number) => number,
  borderingCapitalPairs: ReadonlyArray<readonly [number, number]>,
  neighbourPairs: ReadonlyArray<readonly [number, number]> = [],
  marketCost: (fromId: number, toId: number) => number = cost,
): DemandPair[] {
  const sorted = [...settlements].sort((a, b) => a.id - b.id);
  const pairs: DemandPair[] = [];
  const unorderedKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

  // Market: smallest tier pairs with the cheapest reachable settlement of the next tier up.
  const nearest = (from: EconSettlement, eligible: (s: EconSettlement) => boolean): EconSettlement | undefined => {
    let best: EconSettlement | undefined;
    let bestCost = Infinity;
    for (const o of sorted) {
      if (o.id === from.id || !eligible(o)) continue;
      const c = marketCost(from.id, o.id);
      if (Number.isFinite(c) && c < bestCost) {
        best = o;
        bestCost = c;
      }
    }
    return best;
  };
  // Keyed by the unordered pair, so a neighbour pair that is also a market pair merges into it.
  const marketPairs = new Map<string, DemandPair>();
  for (const s of sorted) {
    let partner: EconSettlement | undefined;
    if (s.tier === 'none') partner = nearest(s, (o) => o.tier !== 'none');
    else if (s.tier === 'municipal') partner = nearest(s, (o) => o.tier === 'provincial' || o.tier === 'capital');
    if (!partner) continue;
    const tonnes =
      MARKET_TONNES_PER_CAPITA *
      Math.min(s.population, partner.population) *
      marketDistanceFactor(marketCost(s.id, partner.id));
    if (tonnes > MIN_SHIPMENT_TONNES) {
      marketPairs.set(unorderedKey(s.id, partner.id), { fromId: s.id, toId: partner.id, tonnes, cls: 'market' });
    }
  }

  // Neighbours: one market pair per distinct reachable neighbour pair, low id first, in id order. A
  // pair that is already a market pair is the same traffic: it keeps the larger of the two tonnages.
  const neighbourKeys = new Map<string, [number, number]>();
  for (const [a, b] of neighbourPairs) {
    if (a === b) continue;
    const pair: [number, number] = a < b ? [a, b] : [b, a];
    neighbourKeys.set(unorderedKey(a, b), pair);
  }
  const bySettlementId = new Map(sorted.map((s) => [s.id, s]));
  const neighbourOnly: DemandPair[] = [];
  for (const [a, b] of [...neighbourKeys.values()].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    const sa = bySettlementId.get(a);
    const sb = bySettlementId.get(b);
    const c = marketCost(a, b);
    if (!sa || !sb || !Number.isFinite(c)) continue;
    const tonnes = NEIGHBOUR_TONNES_PER_CAPITA * Math.min(sa.population, sb.population) * marketDistanceFactor(c);
    const existing = marketPairs.get(unorderedKey(a, b));
    if (existing) existing.tonnes = Math.max(existing.tonnes, tonnes);
    else if (tonnes > MIN_SHIPMENT_TONNES) neighbourOnly.push({ fromId: a, toId: b, tonnes, cls: 'market' });
  }
  pairs.push(...marketPairs.values(), ...neighbourOnly);

  // State: every non-capital settlement owes its polity capital; bordering capitals trade a little.
  const capitalOfPolity = new Map<number, EconSettlement>();
  for (const s of sorted) if (s.tier === 'capital' && !capitalOfPolity.has(s.polityId)) capitalOfPolity.set(s.polityId, s);
  for (const s of sorted) {
    if (s.tier === 'capital') continue;
    const capital = capitalOfPolity.get(s.polityId);
    if (!capital) continue;
    const tonnes = STATE_TONNES_PER_CAPITA * STATE_TIER_MULT[s.tier] * s.population;
    if (tonnes > MIN_SHIPMENT_TONNES) pairs.push({ fromId: s.id, toId: capital.id, tonnes, cls: 'state' });
  }
  for (const [a, b] of borderingCapitalPairs) {
    const sa = bySettlementId.get(a);
    const sb = bySettlementId.get(b);
    if (!sa || !sb) continue;
    const tonnes = BORDER_CAPITAL_TONNES_PER_CAPITA * Math.sqrt(sa.population * sb.population);
    if (tonnes > MIN_SHIPMENT_TONNES) pairs.push({ fromId: a, toId: b, tonnes, cls: 'state' });
  }

  // Goods: cheapest delivered cost first, within the good's reach.
  for (const good of TRADE_GOODS) {
    const reach = REACH_COST[TRADE_GOOD_SPECS[good].valueToWeight];
    const remaining = new Map<number, number>();
    for (const s of sorted) {
      const v = s.goods.surplusDeficit[good] ?? 0;
      if (Math.abs(v) > MIN_SHIPMENT_TONNES) remaining.set(s.id, v);
    }
    const candidates: { from: number; to: number; cost: number }[] = [];
    for (const f of sorted) {
      if ((remaining.get(f.id) ?? 0) <= 0) continue;
      for (const t of sorted) {
        if ((remaining.get(t.id) ?? 0) >= 0) continue;
        const c = cost(f.id, t.id);
        if (Number.isFinite(c) && c <= reach) candidates.push({ from: f.id, to: t.id, cost: c });
      }
    }
    candidates.sort((x, y) => x.cost - y.cost || x.from - y.from || x.to - y.to);
    for (const c of candidates) {
      const tonnes = Math.min(remaining.get(c.from)!, -remaining.get(c.to)!);
      if (tonnes <= MIN_SHIPMENT_TONNES) continue;
      remaining.set(c.from, remaining.get(c.from)! - tonnes);
      remaining.set(c.to, remaining.get(c.to)! + tonnes);
      pairs.push({ fromId: c.from, toId: c.to, tonnes, cls: 'goods', good });
    }
  }
  return pairs;
}

export interface AssignmentResult {
  /** Indexed by TransportEdge.id. */
  edgeTraffic: TrafficByClass[];
  /** Settlement id -> tonnes per year. */
  throughput: Map<number, number>;
  /** Settlement id -> goods received. */
  arrivals: Map<number, GoodTonnes>;
}

/**
 * All-or-nothing assignment of every pair onto its path; no congestion. Goods and state pairs take
 * the cheapest path over land and water; market-class pairs take the cheapest land path, and go by
 * water only when no land path exists (`routeFor`). `paths` may carry searches already run on this
 * graph (by `settlementCostMatrices`).
 */
export function assignTraffic(
  graph: TransportGraph,
  pairs: readonly DemandPair[],
  paths: TransportPaths = new TransportPaths(graph),
): AssignmentResult {
  const edgeTraffic: TrafficByClass[] = graph.edges.map(() => ({ market: 0, goods: 0, state: 0 }));
  const throughput = new Map<number, number>();
  const arrivals = new Map<number, GoodTonnes>();
  const add = (id: number | undefined, v: number): void => {
    if (id !== undefined) throughput.set(id, (throughput.get(id) ?? 0) + v);
  };
  // Lowest settlement id wins when several share a node.
  const settlementAtNode = new Map<number, number>();
  for (const id of [...graph.nodeOfSettlement.keys()].sort((a, b) => a - b)) {
    const node = graph.nodeOfSettlement.get(id)!;
    if (!settlementAtNode.has(node)) settlementAtNode.set(node, id);
  }

  if (paths.graph !== graph) throw new Error('assignTraffic: paths were searched on another graph');

  for (const pair of pairs) {
    if (pair.fromId === pair.toId || !(pair.tonnes > 0)) continue;
    const from = graph.nodeOfSettlement.get(pair.fromId);
    const to = graph.nodeOfSettlement.get(pair.toId);
    if (from === undefined || to === undefined) continue;
    const { sp, end } = routeFor(paths, pair.cls, from, to);
    if (!Number.isFinite(end.cost)) continue;
    let state = end.state;

    // Walk back from the destination, collecting the edges and the node between each pair of them.
    const edgesBack: number[] = [];
    while (sp.prevState[state]! >= 0) {
      edgesBack.push(sp.prevEdge[state]!);
      state = sp.prevState[state]!;
    }
    edgesBack.reverse();
    for (const eid of edgesBack) edgeTraffic[eid]![pair.cls] += pair.tonnes;

    add(pair.fromId, pair.tonnes);
    add(pair.toId, pair.tonnes);
    let node = from;
    for (let i = 0; i < edgesBack.length - 1; i++) {
      const e = graph.edges[edgesBack[i]!]!;
      node = e.a === node ? e.b : e.a;
      const changes = isWater(e.mode) !== isWater(graph.edges[edgesBack[i + 1]!]!.mode);
      add(
        settlementAtNode.get(node),
        pair.tonnes * (changes ? MODE_CHANGE_THROUGHPUT_WEIGHT : PASS_THROUGH_THROUGHPUT_SHARE),
      );
    }
    if (pair.good !== undefined) {
      const got = arrivals.get(pair.toId) ?? {};
      got[pair.good] = (got[pair.good] ?? 0) + pair.tonnes;
      arrivals.set(pair.toId, got);
    }
  }
  return { edgeTraffic, throughput, arrivals };
}

// ---- Upgrade arithmetic and paving budgets ----

/** Paving weights state traffic this many times over, since the state moves what it must move. */
export const STATE_TRAFFIC_PREMIUM = 8;
/**
 * Paving budget in cost units per (person x prosperity). 9.5 with tectonic continents and
 * culture-aligned polities (was 11 after tectonic continents, 13 after the roads rework, 20 before):
 * cleaner coastal corridors and cohesive polity borders lower per-km paving costs, so 11 paved more
 * road than cart road on continents-2026 and mediterranean; 9.5 keeps trails > cart roads > paved roads.
 */
export const PAVING_BUDGET_PER_CAPITA = 9.3;

export interface UpgradeCandidate {
  linkId: number;
  tier: 'unpaved-road' | 'paved-road';
  /** Yearly: weighted traffic x current travel cost. */
  statusQuoCost: number;
  /** Yearly: weighted traffic x travel cost on the new line. */
  newTravelCost: number;
  /**
   * Yearly build and upkeep, keyed by polityId: each edge's cost goes to the polity holding the cell
   * it enters, or on unclaimed land to the end settlements' polities (`chargeBuildCost`); polity 0 only
   * when both ends are unclaimed.
   */
  buildCostByPolity: Map<number, number>;
  /** The mesh edges [u, v] the line builds at `tier`. */
  builtEdges?: ReadonlyArray<readonly [number, number]>;
  /** Polities of the link's end settlements (non-zero, ascending): they may cover a paving shortfall. */
  endPolityIds?: readonly number[];
}
export interface UpgradeDecision extends UpgradeCandidate {
  built: boolean;
  reason: 'pays' | 'does-not-pay' | 'no-budget' | 'unclaimed-land';
  /** Paved and built: what each polity actually paid (shares plus any shortfall it covered). */
  paidByPolity?: Map<number, number>;
}

/** Weighted tonnes used in benefit: paved counts state traffic x STATE_TRAFFIC_PREMIUM. */
export function weightedTraffic(t: TrafficByClass, tier: 'unpaved-road' | 'paved-road'): number {
  return t.market + t.goods + t.state * (tier === 'paved-road' ? STATE_TRAFFIC_PREMIUM : 1);
}

function totalBuildCost(c: UpgradeCandidate): number {
  let sum = 0;
  for (const v of c.buildCostByPolity.values()) sum += v;
  return sum;
}
function benefitOf(c: UpgradeCandidate): number {
  return c.statusQuoCost - c.newTravelCost;
}

/** Cart roads: built iff statusQuoCost - newTravelCost >= total build cost. */
export function decideCartUpgrades(cands: readonly UpgradeCandidate[]): UpgradeDecision[] {
  return cands.map((c) =>
    benefitOf(c) >= totalBuildCost(c)
      ? { ...c, built: true, reason: 'pays' as const }
      : { ...c, built: false, reason: 'does-not-pay' as const },
  );
}

/** Indices of `cands` in the order paving funds them: descending benefit / cost, ties by linkId, then index. */
export function pavedFundingOrder(cands: readonly UpgradeCandidate[]): number[] {
  const ratio = (c: UpgradeCandidate): number => {
    const cost = totalBuildCost(c);
    const benefit = benefitOf(c);
    return cost > 0 ? benefit / cost : benefit > 0 ? Number.POSITIVE_INFINITY : 0;
  };
  return cands
    .map((c, i) => ({ i, linkId: c.linkId, r: ratio(c) }))
    .sort((a, b) => (a.r === b.r ? a.linkId - b.linkId || a.i - b.i : b.r > a.r ? 1 : -1))
    .map(({ i }) => i);
}

/**
 * Paved: must pay as above; then funded in descending benefit / cost (ties by linkId), each polity
 * paying its own share. Where a polity's budget cannot cover its share, the link's end polities
 * (`endPolityIds`, ascending) may pay the shortfall from what they have left after their own shares
 * (a cross-border link's other polity pays what its neighbour cannot); built only if the whole cost
 * is covered. Any cost on polity 0 is 'unclaimed-land'. Budgets are decremented in place and each
 * built decision records `paidByPolity`. Decisions are returned in input order.
 */
export function decidePavedUpgrades(
  cands: readonly UpgradeCandidate[],
  budget: Map<number, number>,
): UpgradeDecision[] {
  const decisions: UpgradeDecision[] = cands.map((c) => ({ ...c, built: false, reason: 'does-not-pay' as const }));
  for (const i of pavedFundingOrder(cands)) {
    const c = cands[i]!;
    const d = decisions[i]!;
    if (benefitOf(c) < totalBuildCost(c)) continue;
    if ((c.buildCostByPolity.get(0) ?? 0) > 0) {
      d.reason = 'unclaimed-land';
      continue;
    }
    const shares = [...c.buildCostByPolity.entries()].sort((a, b) => a[0] - b[0]);
    const paid = new Map<number, number>();
    let shortfall = 0;
    for (const [id, v] of shares) {
      const p = Math.min(v, Math.max(0, budget.get(id) ?? 0));
      paid.set(id, p);
      shortfall += v - p;
    }
    for (const id of c.endPolityIds ?? []) {
      if (!(shortfall > 0)) break;
      const spare = Math.max(0, budget.get(id) ?? 0) - (paid.get(id) ?? 0);
      const take = Math.min(spare, shortfall);
      if (take <= 0) continue;
      paid.set(id, (paid.get(id) ?? 0) + take);
      shortfall -= take;
    }
    if (shortfall > 1e-9 * Math.max(1, totalBuildCost(c))) {
      d.reason = 'no-budget';
      continue;
    }
    for (const [id, v] of paid) budget.set(id, (budget.get(id) ?? 0) - v);
    d.built = true;
    d.reason = 'pays';
    d.paidByPolity = paid;
  }
  return decisions;
}

/** Paving budget per polity: PAVING_BUDGET_PER_CAPITA x sum(population x prosperity). Polity 0 gets none. */
export function pavingBudgets(
  settlements: readonly EconSettlement[],
  prosperity: ReadonlyMap<number, number>,
): Map<number, number> {
  const sums = new Map<number, number>();
  for (const s of settlements) {
    if (s.polityId === 0) continue;
    sums.set(s.polityId, (sums.get(s.polityId) ?? 0) + s.population * (prosperity.get(s.id) ?? DEFAULT_PROSPERITY));
  }
  const out = new Map<number, number>();
  for (const [id, sum] of sums) out.set(id, PAVING_BUDGET_PER_CAPITA * sum);
  return out;
}
