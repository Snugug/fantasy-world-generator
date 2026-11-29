import type { Route, WorldState } from '@fantasy-maps/core';
import {
  buildDemand,
  settlementCostMatrices,
  TransportPaths,
  type EconSettlement,
  type TrafficByClass,
  type TransportEdge,
  type TransportGraph,
} from './economy-trade.js';
import { borderingCapitalPairs } from './road-economy.js';
import { haversineMeters } from './det-geo.js';

/**
 * What a railway costs and earns, and how much of it a polity builds (design §10, rail round 3).
 * Everything here is derived from the state and the land, sea and river routes alone, so a rebuild
 * of the rail network reads the same figures as a fresh generation.
 */
export const RAIL_ECONOMICS = {
  /**
   * Main-line rail a polity may have, as a share of its paved road length, by `railMaturity`.
   * History: 2–7% in the first decade of a railway age, 0.3–0.5 after about thirty years,
   * 0.7–1.0 after about fifty (reports/Rail and paved road balance, recommendation 1).
   */
  shareByMaturity: [
    [0, 0.05],
    [0.5, 0.5],
    [1, 1.0],
  ] as ReadonlyArray<readonly [number, number]>,
  /**
   * Cost per tonne per km by rail, in the trail-km equivalents of MODE_COST_PER_TONNE_KM: a tenth
   * of wagon haulage (the research's only rate evidence), wagons costing 0.33 on paved road and
   * 0.5 on cart road. Round 3 used 0.11, a third of paved road, and with it rail lost almost every
   * haul under 150 km.
   */
  costPerTonneKm: 0.04,
  /**
   * Per tonne, loading or unloading at a station. A road journey pays nothing at its ends, so this
   * is all rail is charged that the road is not: about half a full repack between pack animals
   * and wagons (SURFACE_CHANGE_COST.trailRoad, 15). Round 3 charged 15 at each end, which alone
   * was more than the whole road cost of a typical 70 km haul on paved road (about 25).
   */
  stationTransferCost: 8,
  /**
   * How sharply traffic chooses between rail and the way it goes today: the share by rail is
   * 1 / (1 + (rail cost ÷ present cost)^4). Equal costs split the traffic evenly; rail at half
   * the cost takes sixteen parts in seventeen.
   */
  modeChoiceExponent: 4,
  /**
   * Cost of a kilometre of line by ground, in kilometres of level line: the ratio in which
   * construction was subsidised for level, foothill and mountain ground (recommendation 6).
   */
  terrainCost: { level: 1, foothill: 2, mountain: 3 },
  /** A step at or over this grade is foothill ground; at or over the next, mountain ground. */
  foothillGrade: 0.006,
  mountainGrade: 0.015,
  /** A kilometre of tunnel costs this many kilometres of level line, times the ground factor. */
  tunnelCostFactor: 4,
  /** Upkeep of tunnel against surface line, and the surface line's upkeep capitalised as a share of its cost. */
  tunnelUpkeepFactor: 3,
  surfaceUpkeepShare: 0.5,
  /** Grade inside a tunnel, as a share of the ruling gradient. */
  tunnelGradeShare: 0.8,
  /**
   * A cap is "about" its length: a tunnel this share over it is still built (owner, 2026-11-19:
   * Bixian–Tianming's 5.1 km at the 5 km default "is fine").
   */
  tunnelCapTolerance: 0.05,
  /** Longest single tunnel, km, by `railMaturity`. */
  tunnelCapKmByMaturity: [
    [0, 1],
    [0.5, 5],
    [1, 15],
  ] as ReadonlyArray<readonly [number, number]>,
  /** A tunnelling people's tunnels cost this share and may be this many times longer. */
  tunnellerCostFactor: 0.5,
  tunnellerCapFactor: 2,
  /** Ground with more yearly rain than this is wet ground for a tunnel (factor 2); under a river it is water-bearing (factor 3). */
  wetGroundPrecipMm: 1400,
  /** Culture architectural styles that mark a tunnelling people. */
  tunnellerStyles: ['subterranean-hold'] as ReadonlyArray<string>,
} as const;

function interpolate(table: ReadonlyArray<readonly [number, number]>, x: number): number {
  const v = Math.min(table[table.length - 1]![0], Math.max(table[0]![0], Number.isFinite(x) ? x : table[0]![0]));
  for (let i = 0; i + 1 < table.length; i++) {
    const [x0, y0] = table[i]!;
    const [x1, y1] = table[i + 1]!;
    if (v <= x1) return y0 + ((y1 - y0) * (v - x0)) / (x1 - x0);
  }
  return table[table.length - 1]![1];
}

/** Main-line rail length a polity may have per unit of its paved road length, at `maturity` (0..1). */
export function railShare(maturity: number): number {
  return interpolate(RAIL_ECONOMICS.shareByMaturity, maturity);
}

/** Longest single tunnel, metres, at `maturity` (0..1), for a tunnelling people or not. */
export function tunnelCapMeters(maturity: number, tunneller: boolean): number {
  return interpolate(RAIL_ECONOMICS.tunnelCapKmByMaturity, maturity) * 1000 * (tunneller ? RAIL_ECONOMICS.tunnellerCapFactor : 1);
}

/**
 * Metres of a step that run underground when the step is too steep to climb in the open: the part
 * of it above the height the approach can reach at the tunnel grade. A step rising `riseMeters`
 * over `runMeters` on ground of even slope is climbed at `tunnelGrade` from its foot, and the track
 * is under the ground for the share of the run the ground has risen past it: run × (1 − grade ÷ slope).
 * 0 when the step is no steeper than `tunnelGrade`.
 */
export function tunnelMetersOfStep(riseMeters: number, runMeters: number, tunnelGrade: number): number {
  const rise = Math.abs(riseMeters);
  if (!(runMeters > 0) || !(rise > 0)) return 0;
  const slope = rise / runMeters;
  if (slope <= tunnelGrade) return 0;
  return runMeters * (1 - tunnelGrade / slope);
}

/**
 * How much dearer a metre of open line is on ground of sustained grade `slope` than on the level:
 * it rises gently, then steeply past `onset` (the steep-grade onset), so a line goes round high
 * ground where a way exists. The rail planner's stage 1 step cost and stage 2 laying both use it.
 */
export function stage1GradePenalty(slope: number, onset: number): number {
  const over = Math.max(0, slope - onset);
  return 1 + Math.pow(slope / 0.013, 2.1) + Math.pow(over / 0.007, 3.2) * 0.65;
}

/** Cost of a kilometre of surface line on a step of this grade, in kilometres of level line. */
export function terrainCostFactor(grade: number): number {
  if (grade >= RAIL_ECONOMICS.mountainGrade) return RAIL_ECONOMICS.terrainCost.mountain;
  if (grade >= RAIL_ECONOMICS.foothillGrade) return RAIL_ECONOMICS.terrainCost.foothill;
  return RAIL_ECONOMICS.terrainCost.level;
}

/** Cost of a kilometre of tunnel, in kilometres of level line: driving it, and its upkeep above a surface line's. */
export function tunnelCostFactor(groundFactor: number, tunneller: boolean): number {
  const drive = RAIL_ECONOMICS.tunnelCostFactor * groundFactor * (tunneller ? RAIL_ECONOMICS.tunnellerCostFactor : 1);
  return drive + (RAIL_ECONOMICS.tunnelUpkeepFactor - 1) * RAIL_ECONOMICS.surfaceUpkeepShare;
}

/** Tonnes a year per kilometre-of-level-line of cost. */
export function lineScore(tonnes: number, costKm: number): number {
  return costKm > 0 ? tonnes / costKm : 0;
}

/** Share of a pair's traffic that goes by rail when rail costs `railCost` a tonne and the pair pays `presentCost` today. */
export function shareByRail(railCost: number, presentCost: number): number {
  if (!(presentCost > 0)) return 0;
  if (!Number.isFinite(presentCost)) return 1;
  const ratio = railCost / presentCost;
  const squared = ratio * ratio;
  return 1 / (1 + squared * squared);
}

/** Per-tonne cost of a journey of `railKm` by rail, station to station. */
export function railJourneyCost(railKm: number): number {
  return 2 * RAIL_ECONOMICS.stationTransferCost + RAIL_ECONOMICS.costPerTonneKm * railKm;
}

export interface RailDemandPair {
  a: number;
  b: number;
  tonnes: number;
  cls: keyof TrafficByClass;
  /** What the pair's traffic pays per tonne today, by the cheapest of road, river and sea. */
  presentCost: number;
}

export interface RailEconomy {
  /** Every demand pair between two settlements, with its present cost. */
  pairs: RailDemandPair[];
  /** Settlement id → indices into `pairs`. */
  pairsOf: Map<number, number[]>;
  /** What a tonne pays today between two settlements by the cheapest of road, river and sea (Infinity if no way). */
  presentCost: (fromId: number, toId: number) => number;
  /** Tonnes a year on the busiest land route or water lane, by the same assignment (the scale of `Route.traffic`). */
  busiestTonnes: number;
}

/**
 * The demand between settlements and what each pair pays today, from the state and the land, sea
 * and river routes: the road economy's own demand model (`buildDemand`) over a transport graph made
 * of the routes (one edge per land route at its surface, one per water lane).
 */
export function buildRailEconomy(state: WorldState, routes: readonly Route[]): RailEconomy {
  // Lengths are measured here: a fresh generation has not filled `lengthMeters` yet.
  const R = state.meta.planetRadiusMeters;
  const lengthKm = (r: Route): number => {
    let m = 0;
    for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
      m += haversineMeters(r.coordinates[i]!, r.coordinates[i + 1]!, r.coordinates[i + 2]!, r.coordinates[i + 3]!, R);
    }
    return m / 1000;
  };
  const settlements = [...state.settlements].sort((x, y) => x.id - y.id);
  const nodeOfCell = new Map<number, number>();
  const nodeAt = (cell: number): number => {
    let n = nodeOfCell.get(cell);
    if (n === undefined) {
      n = nodeOfCell.size;
      nodeOfCell.set(cell, n);
    }
    return n;
  };
  const nodeOfSettlement = new Map<number, number>();
  const cellOfSettlement = new Map<number, number>();
  for (const s of settlements) {
    nodeOfSettlement.set(s.id, nodeAt(s.cellId));
    cellOfSettlement.set(s.id, s.cellId);
  }
  const edges: TransportEdge[] = [];
  const neighbourKeys = new Set<string>();
  const neighbourPairs: Array<[number, number]> = [];
  for (const r of routes) {
    if (r.toRuralSiteId !== undefined) continue;
    if (r.medium === 'land' && r.surface) {
      const a = nodeAt(r.cellPath[0]!);
      const b = nodeAt(r.cellPath[r.cellPath.length - 1]!);
      // Paved or not is all rail reads of a road's surface: a cart road and a trail are both taken
      // as cart road, so which unpaved roads were upgraded does not move the railway.
      if (a !== b) edges.push({ id: edges.length, a, b, lengthKm: lengthKm(r), mode: r.surface === 'paved-road' ? 'paved-road' : 'unpaved-road' });
      const lo = Math.min(r.fromSettlementId, r.toSettlementId);
      const hi = Math.max(r.fromSettlementId, r.toSettlementId);
      if (lo !== hi && !neighbourKeys.has(`${lo}:${hi}`)) {
        neighbourKeys.add(`${lo}:${hi}`);
        neighbourPairs.push([lo, hi]);
      }
    } else if (r.medium === 'sea' || r.medium === 'river') {
      const a = nodeOfSettlement.get(r.fromSettlementId);
      const b = nodeOfSettlement.get(r.toSettlementId);
      if (a !== undefined && b !== undefined && a !== b) {
        edges.push({ id: edges.length, a, b, lengthKm: lengthKm(r), mode: r.medium });
      }
    }
  }
  const graph: TransportGraph = { nodeCount: nodeOfCell.size, edges, nodeOfSettlement };
  const ids = settlements.map((s) => s.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const paths = new TransportPaths(graph);
  const matrices = settlementCostMatrices(graph, ids, paths);
  const econ: EconSettlement[] = settlements.map((s) => ({
    id: s.id,
    polityId: s.polityId,
    tier: s.administrativeTier,
    population: s.population,
    goods: {
      production: s.economy.production,
      demand: s.economy.demand,
      surplusDeficit: s.economy.surplusDeficit,
    },
  }));
  const goodsCost = (a: number, b: number): number => matrices.goods[index.get(a)!]![index.get(b)!]!;
  const marketCost = (a: number, b: number): number => matrices.market[index.get(a)!]![index.get(b)!]!;
  const demand = buildDemand(econ, goodsCost, borderingCapitalPairs(state), neighbourPairs, marketCost);

  const pairs: RailDemandPair[] = [];
  const pairsOf = new Map<number, number[]>();
  for (const p of demand) {
    if (p.fromId === p.toId || !(p.tonnes > 0)) continue;
    const presentCost = p.cls === 'market' ? marketCost(p.fromId, p.toId) : goodsCost(p.fromId, p.toId);
    const i = pairs.length;
    pairs.push({ a: p.fromId, b: p.toId, tonnes: p.tonnes, cls: p.cls, presentCost });
    (pairsOf.get(p.fromId) ?? pairsOf.set(p.fromId, []).get(p.fromId)!).push(i);
    (pairsOf.get(p.toId) ?? pairsOf.set(p.toId, []).get(p.toId)!).push(i);
  }
  // The busiest edge is bounded below by the heaviest single pair and above by all traffic through
  // one settlement; the heaviest settlement's summed pairs is the scale used for rail traffic.
  let busiestTonnes = 0;
  for (const list of pairsOf.values()) {
    let t = 0;
    for (const i of list) t += pairs[i]!.tonnes;
    if (t > busiestTonnes) busiestTonnes = t;
  }
  const presentCost = (a: number, b: number): number => {
    const i = index.get(a);
    const j = index.get(b);
    return i === undefined || j === undefined ? Infinity : matrices.goods[i]![j]!;
  };
  return { pairs, pairsOf, presentCost, busiestTonnes };
}

/** Paved road length, km, by `${polityId}:${landmass}`, each route step counted to the polity of the cell it leaves. */
export function pavedKmByPolityLand(
  state: WorldState,
  routes: readonly Route[],
  landComp: Int32Array,
  stepMeters: (u: number, v: number) => number,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of routes) {
    if (r.medium !== 'land' || r.surface !== 'paved-road') continue;
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      const u = r.cellPath[i]!;
      const polity = state.cells.polityId[u]!;
      if (polity <= 0) continue;
      const key = `${polity}:${landComp[u]}`;
      out.set(key, (out.get(key) ?? 0) + stepMeters(u, r.cellPath[i + 1]!) / 1000);
    }
  }
  return out;
}
