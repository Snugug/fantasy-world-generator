// The rail network: what the rest of the generator, the tiles and the tests import. The planner
// itself is in ./rail/ (start at ./rail/generate.ts, which plans the network and plans it again while
// a check on the drawn track fails, and ./rail/plan.ts, one plan from first trunk to last branch).
export { RAILWAY_ENGINEERING_RULES, RAIL_NETWORK_RULES, RAIL_PLAN_RULES } from './rail/rules.js';
export { type SettlementCommodityProfile, computeSettlementCommodityProfiles } from './rail/commodities.js';
export { GROUND_PROFILE_OPTS } from './rail/plan-memo.js';
export { type HalfEdgeMetrics, RAIL_HEIGHT_CUTOFF_METERS, elevationPenaltyOf, stepStaticMultiplier, forgetRailGround, railGroundCostOfLine } from './rail/step-ground.js';
export { type RailLineKind, type RailPlanReport, railFeederTonnesFor, halfEdgeMetricsFor, railPlanReportFor, restoreRailPlanReport } from './rail/report.js';
export { generateEngineeredRailRoutes } from './rail/generate.js';
export { refreshRailTraffic } from './rail/traffic.js';
