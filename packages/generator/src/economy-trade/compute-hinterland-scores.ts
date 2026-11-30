// `GoodTonnes`, `SettlementGoods`, `HinterlandScores`, `computeHinterlandScores`, `computeBasePopulations`, `BASE_POPULATION_RANGE` and what goes with them.
import { computeSettlementCommodityProfiles } from '../rail.js';
import { collectSettlementHinterland, computeDryLandComponents } from '../road-graph.js';
import {
  type AdministrativeTier,
  BIOMES,
  createPrng,
  TRADE_GOOD_SPECS,
  TRADE_GOODS,
  type TradeGood,
  type WorldState,
} from '@fantasy-maps/core';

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

export const MANUFACTURED_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'manufactured');

export const RAW_GOODS = TRADE_GOODS.filter((g) => TRADE_GOOD_SPECS[g].category === 'raw');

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
