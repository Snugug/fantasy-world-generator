export { TRAVEL_MODES } from '@fantasy-maps/core';
export { type TravelMode } from '@fantasy-maps/core';
export { type TravelSpeedsKmh } from '@fantasy-maps/core';
export { DEFAULT_TRAVEL_SPEEDS_KMH } from '@fantasy-maps/core';
export {
  DISTANCE_UNITS, type DistanceUnit, TEMPERATURE_UNITS, type TemperatureUnit, formatElevation, formatTemperature, formatPrecipitation,
  formatMapWidth, formatTemperatureOffsetOption, formatSlugLabel, type ScaleBarMetrics, computeScaleBar, pickNextWorldSeed,
  type CanonicalLandmassTemplate, type LandmassTemplateOption, LANDMASS_TEMPLATE_OPTIONS, type CartographicOverlayId,
  type CartographicOverlayDef,
} from './studioHelpers/compute-scale-bar.js';
export {
  CARTOGRAPHIC_OVERLAYS, OVERLAY_TRANSPORT_TECH_KEY, getVisibleOverlays, LAYER_TRANSPORT_TECH_KEY, effectiveLayerVisibility,
  applyTransportTechToStyle, isOverlayChecked, applyOverlayVisibility, type ScreenCameraSnapshot, projectLonLatToScreen,
} from './studioHelpers/cartographic-overlays.js';
export {
  pickCanvasInspectableSettlement, type BiomeGuideEntry, BIOME_GUIDE_ENTRIES, styleUsesTimeUniform, TRAVEL_MODE_TRANSPORT_TECH_KEY,
  getVisibleTravelModes, TRAVEL_MODE_LABELS, MIN_TRAVEL_SPEED_KMH, MAX_TRAVEL_SPEED_KMH, KM_PER_MILE, kmhToDisplay, displayToKmh,
  formatSpeedUnit, parseSpeedDraft, parseCountDraft, formatLanguageMeta, resolveDeFactoPolityLanguage, type StreetBuildingReligion,
} from './studioHelpers/resolve-de-facto-polity-language.js';
export {
  resolveStreetBuildingReligion, formatStyleLabel, formatArchitectureHeritage, formatWardCultureTag, formatSubstrateSummary,
} from './studioHelpers/resolve-street-building-religion.js';
