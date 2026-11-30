/// <reference path="./vendor-types.d.ts" />
export {
  CITY_POLYGON_SOURCES, CITY_LINE_SOURCES, CITY_SYMBOL_SOURCES, type IndexedSettlementBox, SettlementBBoxIndex, buildSettlementBBoxIndex,
  type IndexedRuralSiteBox, RuralSiteBBoxIndex, buildRuralSiteBBoxIndex, clipPolygonToRect,
} from './city-tile/clip-polygon-to-rect.js';
export { clipPolylineToRect, type CityCompiledTileLayers } from './city-tile/clip-polyline-to-rect.js';
export { compileCityTileLayers } from './city-tile/compile-city-tile-layers.js';
export {
  type MacroTransitSource, type IndexedMacroLineFeature, indexMacroLineCollection, clipPolylineOutsideConvex,
} from './city-tile/clip-polyline-outside-convex.js';
export {
  STATION_TRACK_SPACING_M, STATION_TRACK_MIN_PX, STATION_TRACKS_APART_PX, STATION_TRACKS_FADE_FROM, STATION_THROUGH_SCALAR_B,
  PLATFORM_EDGE_LINE_KIND, FREIGHT_TRACK_LINE_KIND, RAIL_BRIDGE_DECK_LINE_KIND, RAIL_BRIDGE_LINE_KIND, LEVEL_CROSSING_LINE_KIND,
  CROSSING_RAILS_LINE_KIND, RAIL_BRIDGE_SHADOW_SCALE, stationTracksApartZoom,
} from './city-tile/split-at-throat.js';
export { compileCityAdjustedMacroLines } from './city-tile/compile-city-adjusted-macro-lines.js';
