import type { SpatialQueryEngine } from './spatial-query-engine.js';

/** The arguments of `spatialQueryEngineQueryFeaturesAt`, as its parts take them. */
export interface SpatialQueryEngineQueryFeaturesAtArgs {
  self: SpatialQueryEngine;
  lon: number;
  lat: number;
  zoom: number;
}
