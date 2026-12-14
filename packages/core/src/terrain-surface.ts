export {
  type SurfaceTriangulation, computeCellElevationGradients, surfaceBarycentric, type SurfaceLocator, siteStartTriangles,
  findSurfaceTriangle, surfaceElevationInTriangle, type GroundField,
} from './terrain-surface/compute-cell-elevation-gradients.js';
export {
  computeGroundField, GROUND_CAND_STRIDE, type GroundCandidates, getGroundCandidatesTable, groundCandidatesOf,
  filterGroundCandidatesForBox, smoothGroundElevationWithCandidates, smoothGroundElevation,
} from './terrain-surface/ground-candidates-of.js';
export {
  type VolcanoReliefSpec, type VolcanoReliefField, sampleVolcanoSpecCanonical, buildVolcanoReliefFieldFromParts,
  buildVolcanoReliefField, evaluateVolcanicReliefAtCanonical, filterVolcanoSpecsForBox,
  evaluateVolcanicReliefSpecsAtLonLat, evaluateVolcanicReliefAtLonLat,
} from './terrain-surface/volcanic-relief.js';
