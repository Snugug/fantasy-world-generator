export {
  type GoodTonnes, type SettlementGoods, BASE_POPULATION_RANGE, POPULATION_FOOD_WEIGHT, POPULATION_SEED_WEIGHT, FOOD_SCORE_WEIGHTS,
  DEMAND_TONNES_PER_CAPITA, STAPLE_GOODS, PROSPERITY_DEMAND_BASE, DEFAULT_PROSPERITY, HINTERLAND_LABOUR_CAP, RAW_YIELD_TONNES_PER_WORKER,
  STONE_MINING_MULTIPLIER, STONE_MIN_ELEVATION_M, WOOL_LIVESTOCK_FRACTION, SALT_BIOMES, WOOL_BIOMES, SPICE_BIOMES, WORKSHOP_SHARE,
  TONNES_PER_WORKSHOP_WORKER, INPUT_TONNES_PER_OUTPUT, type HinterlandScores, computeHinterlandScores, computeBasePopulations,
} from './economy-trade/compute-hinterland-scores.js';
export {
  computeProductionAndDemand, type TransportMode, MODE_COST_PER_TONNE_KM, PORT_TRANSFER_COST, SURFACE_CHANGE_COST, REACH_COST,
  MARKET_TONNES_PER_CAPITA, NEIGHBOUR_TONNES_PER_CAPITA, MARKET_REFERENCE_COST, MARKET_DECAY_EXPONENT, STATE_TONNES_PER_CAPITA,
  STATE_TIER_MULT, BORDER_CAPITAL_TONNES_PER_CAPITA, PASS_THROUGH_THROUGHPUT_SHARE, MODE_CHANGE_THROUGHPUT_WEIGHT, MIN_SHIPMENT_TONNES,
  type TransportEdge, type TransportGraph, type TrafficByClass, type EconSettlement, type DemandPair,
} from './economy-trade/compute-production-and-demand.js';
export {
  TransportPaths, settlementCostMatrices, settlementCostMatrix, marketDistanceFactor,
} from './economy-trade/settlement-cost-matrices.js';
export {
  buildDemand, type AssignmentResult, assignTraffic, STATE_TRAFFIC_PREMIUM, PAVING_BUDGET_PER_CAPITA, type UpgradeCandidate,
  type UpgradeDecision, weightedTraffic, decideCartUpgrades, pavedFundingOrder,
} from './economy-trade/build-demand.js';
export { decidePavedUpgrades, pavingBudgets } from './economy-trade/decide-paved-upgrades.js';
