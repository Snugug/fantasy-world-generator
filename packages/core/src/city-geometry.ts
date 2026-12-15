export {
  CITY_METER_SCALE, CITY_MAX_QUANTIZED, ARCHITECTURAL_LABEL_EXTRA_CHARS, CITY_POLY_ROLE, CITY_LINE_KIND, type CityGroundKind,
  type CityWaterKind, type CityStreetTier, type CityBuildingKind, type CityLandmarkPartRole, type CityFortNodeKind, type CityWardPolygon,
  type CityGroundArea, type CityWaterArea, type CityWaterLine, type CityStreetSegment, type CityRailCrossing, type CityWallSegment,
  type CityFortNode, type CityBuildingFootprint, type CityLandmarkPart, type CityLandmarkFeature,
} from './city-geometry/city-poly-role.js';
export {
  type CityMicroLabel, TRIP_SERVICE_ID_BASE, tripServiceIdFor, isTripServiceId, type CityRailApproach,
  type CityTransitRailApproaches, type CityRailServicePath, type CityTransitHubs,
  type CityPeriUrbanBelt, type RealizedSettlementGeometry, type SettlementGeometryResolver, quantizeCityMeters, dequantizeCityMeters,
  localMetersToLonLat, lonLatToLocalMeters, encodeMeterRing, decodeMeterRing, encodeMeterPolyline, decodeMeterPolyline,
  computeQuantizedBoundsMeters, pointInQuantizedRing, pointInQuantizedPolygon,
} from './city-geometry/compute-quantized-bounds-meters.js';
