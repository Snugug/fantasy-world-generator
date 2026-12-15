export {
  type SurfaceTriangulation, computeCellElevationGradients, surfaceBarycentric, type SurfaceLocator, siteStartTriangles,
  findSurfaceTriangle, surfaceElevationInTriangle, type GroundField,
} from './terrain-surface/compute-cell-elevation-gradients.js';
export {
  computeGroundField, GROUND_CAND_STRIDE, type GroundCandidates, getGroundCandidatesTable, groundCandidatesOf,
  filterGroundCandidatesForBox, smoothGroundElevationWithCandidates, smoothGroundElevation,
  COASTAL_SHELF_START_SHARE, COASTAL_SHELF_FLOOR_SHARE, COASTAL_SHELF_FLOOR_SPAN, COASTAL_SHELF_BLEND_SPAN,
  applyCoastalShelfElevation,
} from './terrain-surface/ground-candidates-of.js';
export {
  WATERFALL_ESCARPMENT_RADIUS_M, type WaterfallEscarpmentRecord, getWorldWaterfallEscarpments,
  collectTileWaterfallEscarpments, evaluateWaterfallEscarpmentDelta, applyWaterfallEscarpmentElevation,
} from './terrain-surface/waterfall-escarpment.js';
export {
  type VolcanoReliefSpec, type VolcanoReliefField, sampleVolcanoSpecCanonical, buildVolcanoReliefFieldFromParts,
  buildVolcanoReliefField, evaluateVolcanicReliefAtCanonical, filterVolcanoSpecsForBox,
  evaluateVolcanicReliefSpecsAtLonLat, evaluateVolcanicReliefAtLonLat,
} from './terrain-surface/volcanic-relief.js';
