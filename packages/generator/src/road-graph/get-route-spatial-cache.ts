// `isDryLandCell`, `isOceanCell`, `segmentStaysDryLand`, `findTerrainDeflectedLandCrossing`, `buildSafeLandCoordinates`, `RouteSearchScratch` and what goes with them.
export {
  DEG_TO_RAD, isDryLandCell, isOceanCell, segmentStaysDryLand, findTerrainDeflectedLandCrossing, buildSafeLandCoordinates,
  type RouteSearchScratch, createRouteSearchScratch, type RouteSpatialCache,
} from './get-route-spatial-cache/find-terrain-deflected-land-crossing.js';
export { getRouteSpatialCache } from './get-route-spatial-cache/get-route-spatial-cache.js';
