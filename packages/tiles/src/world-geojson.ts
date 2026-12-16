export {
  PASSING_LOOP_SCALAR_B,
  SINGLE_TRACK_BRIDGE_SCALAR_B,
  SINGLE_TRACK_RAIL_SCALAR_B,
  groupRingsIntoPolygons,
  type VoronoiTopology,
} from './world-geojson/group-rings-into-polygons.js';
export { buildVoronoiTopology } from './world-geojson/build-voronoi-topology.js';
export { type WorldGeoJsonCollections } from './world-geojson/compute-polity-label-anchors.js';
export {
  setLabelAnchorAccelerator,
  type LabelAnchorAccelerator,
  type LabelAnchors,
} from './world-geojson/label-anchor-accel.js';
export { buildWorldGeoJsonSources } from './world-geojson/build-world-geo-json-sources.js';
export { buildTransportGeoJsonSources, type TransportGeoJsonCollections } from './world-geojson/build-transport-geo-json-sources.js';
export {
  buildCellsGeoJsonSource,
  buildWorldGeoJson,
  buildReligionGeoJsonSource,
  buildLanguageGeoJsonSource,
  buildCultureGeoJsonSource,
  type SubdivisionOverlaySources,
} from './world-geojson/build-share-overlay-geo-json-source.js';
export { buildProvinceOverlaySources } from './world-geojson/build-province-overlay-sources.js';
export {
  buildMunicipalityOverlaySources,
  buildVolcanoesGeoJsonSource,
  buildSeismicZonesGeoJsonSource,
  buildFaultLinesGeoJsonSource,
  buildLandUseGeoJsonSource,
} from './world-geojson/build-municipality-overlay-sources.js';
export { buildRuralSitesGeoJsonSource } from './world-geojson/build-rural-sites-geo-json-source.js';
export {
  type NaturalLandmarkGeoInput,
  buildNaturalLandmarksGeoJsonSource,
} from './world-geojson/build-natural-landmarks-geo-json-source.js';
