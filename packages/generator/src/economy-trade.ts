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
  salt: 0.005,
  timber: 0.15,
  stone: 0.05,
  ore: 0.01,
  wool: 0.004,
  spices: 0.0002,
  textiles: 0.003,
  metalware: 0.004,
  pottery: 0.006,
  leatherwork: 0.002,
  spirits: 0.01,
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
  salt: 0.05,
  timber: 0.4,
  stone: 0.15,
  ore: 0.06,
  wool: 0.02,
  spices: 0.003,
  textiles: 0,
  metalware: 0,
  pottery: 0,
  leatherwork: 0,
  spirits: 0,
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

export const WORKSHOP_SHARE: Readonly<Record<AdministrativeTier, number>> = {
  none: 0,
  municipal: 0.04,
  provincial: 0.07,
  capital: 0.09,
};
export const TONNES_PER_WORKSHOP_WORKER = 0.5;
export const INPUT_TONNES_PER_OUTPUT = 1.5;

const MANUFACTURED_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'manufactured');
const RAW_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'raw');

interface HinterlandScores {
  scores: Partial<Record<TradeGood, number>>;
  food: number;
}

function computeHinterlandScores(state: WorldState): Map<number, HinterlandScores> {
  const { mesh, cells, settlements } = state;
  const landComp = computeDryLandComponents(state);
  const profiles = computeSettlementCommodityProfiles(state, landComp);
  const out = new Map<number, HinterlandScores>();

  for (const s of settlements) {
    const p = profiles.get(s.id)!;
    const { ring } = collectSettlementHinterland(state, landComp, s.cellId);
    const n = Math.max(1, ring.size);
    let highShare = 0;
    let saltShare = 0;
    let woolAcc = 0;
    let spiceShare = 0;
    for (const c of ring) {
      const biome = BIOMES[cells.biomeId[c]!]!;
      if (cells.elevationMeters[c]! > STONE_MIN_ELEVATION_M) highShare++;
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
      if (SPICE_BIOMES.has(biome)) spiceShare++;
    }
    const scores: Partial<Record<TradeGood, number>> = {
      grain: p.grainScore,
      timber: p.timberScore,
      ore: p.miningScore,
      livestock: p.livestockScore,
      fish: p.maritimeScore,
      stone: p.miningScore * STONE_MINING_MULTIPLIER * (highShare / n),
      salt: saltShare / n,
      wool: WOOL_LIVESTOCK_FRACTION * (woolAcc / n),
      spices: spiceShare / n,
    };
    const food = Math.min(1, Math.max(0, FOOD_SCORE_WEIGHTS.grain * p.grainScore +
          FOOD_SCORE_WEIGHTS.maritime * p.maritimeScore +
          FOOD_SCORE_WEIGHTS.livestock * p.livestockScore));
    out.set(s.id, { scores, food });
  }
  return out;
}

/**
 * Base population before any road exists. Position in the tier range =
 * 0.7 * food score + 0.3 * the settlement's own seeded draw. Pinned settlements keep theirs.
 */
export function computeBasePopulations(state: WorldState): Map<number, number> {
  const hinterland = computeHinterlandScores(state);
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
): Map<number, SettlementGoods> {
  const hinterland = computeHinterlandScores(state);
  const result = new Map<number, SettlementGoods>();
  const firstPass = inputsAvailable.size === 0;

  for (const s of state.settlements) {
    const pop = population.get(s.id) ?? s.population;
    const pros = prosperity.get(s.id) ?? DEFAULT_PROSPERITY;
    const labour = Math.min(pop, HINTERLAND_LABOUR_CAP);
    const scores = hinterland.get(s.id)!.scores;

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
