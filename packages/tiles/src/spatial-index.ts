/// <reference path="./vendor-types.d.ts" />
export {
  type HitWardDetails,
  type HitLandmarkDetails,
  type HitBuildingDetails,
  type HitRailServiceSummary,
  type HitRiverMeta,
  type HitTestResult,
} from './spatial-index/get-building-bboxes.js';
export {
  SpatialQueryEngine,
  SpatialQueryEngine as SpatialHitTester,
  spatialQueryEngineFindClosestMatchingCell,
} from './spatial-index/spatial-query-engine.js';
export { spatialQueryEngineQueryFeaturesAt } from './spatial-index/spatial-query-engine-query-features-at.js';
