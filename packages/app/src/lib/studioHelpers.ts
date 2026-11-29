import {
  BIOMES,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  TRAVEL_MODES,
  CANONICAL_LANDMASS_TEMPLATES,
  EARTH_RADIUS_METERS,
  lonLatToMercatorNormalized,
  type ArchitecturalStyle,
  type Biome,
  type Culture,
  type Language,
  type Polity,
  type Religion,
  type Settlement,
  type SettlementArchitecture,
  type TransportTechParams,
  type TravelMode,
  type TravelSpeedsKmh,
  type WardCultureTag,
} from '@fantasy-maps/core';
import type { MapStyleSpec } from '@fantasy-maps/renderer';

export const DISTANCE_UNITS = ['metric', 'imperial'] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export const TEMPERATURE_UNITS = ['celsius', 'fahrenheit'] as const;
export type TemperatureUnit = (typeof TEMPERATURE_UNITS)[number];

const FEET_PER_METER = 3.28084;
const FEET_PER_MILE = 5280;
const MM_PER_INCH = 25.4;
const MILES_PER_KM = 0.621371;

export function formatElevation(meters: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const ft = Math.round(meters * FEET_PER_METER) || 0;
    return `${ft.toLocaleString('en-US')} ft`;
  }
  const m = Math.round(meters) || 0;
  return `${m.toLocaleString('en-US')} m`;
}

export function formatTemperature(celsius: number, unit: TemperatureUnit = 'celsius'): string {
  const raw = unit === 'fahrenheit' ? (celsius * 9) / 5 + 32 : celsius;
  const fixed = Math.abs(raw) < 0.05 ? '0.0' : raw.toFixed(1);
  return unit === 'fahrenheit' ? `${fixed}°F` : `${fixed}°C`;
}

export function formatPrecipitation(mmPerYear: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const inches = Math.max(0, mmPerYear) / MM_PER_INCH;
    return `${inches.toFixed(1)} in/yr`;
  }
  const mm = Math.round(Math.max(0, mmPerYear)) || 0;
  return `${mm.toLocaleString('en-US')} mm/yr`;
}

export function formatMapWidth(km: number, unit: DistanceUnit = 'metric'): string {
  if (unit === 'imperial') {
    const mi = Math.round(km * MILES_PER_KM) || 0;
    return `${mi.toLocaleString('en-US')} mi`;
  }
  const roundedKm = Math.round(km) || 0;
  return `${roundedKm.toLocaleString('en-US')} km`;
}

export function formatTemperatureOffsetOption(
  offsetC: number,
  unit: TemperatureUnit = 'celsius',
): string {
  if (offsetC === 0) return 'Standard';
  const delta = unit === 'fahrenheit' ? Math.round((offsetC * 9) / 5) : Math.round(offsetC);
  const unitSuffix = unit === 'fahrenheit' ? '°F' : '°C';
  if (delta < 0) return `Cool ${delta}${unitSuffix}`;
  return `Warm +${delta}${unitSuffix}`;
}

export function formatSlugLabel(slug: string): string {
  return slug
    .split('-')
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(' ');
}

function snap125Floor(maxVal: number): number {
  if (!(maxVal > 0)) return 1;
  const exp = Math.floor(Math.log10(maxVal));
  const pow10 = 10 ** exp;
  const norm = maxVal / pow10;
  if (norm >= 5) return 5 * pow10;
  if (norm >= 2) return 2 * pow10;
  return 1 * pow10;
}

export interface ScaleBarMetrics {
  metersPerPx: number;
  snappedMeters: number;
  widthPx: number;
  barWidthPx: number;
  label: string;
  unit: DistanceUnit;
}

export function computeScaleBar(
  zoom: number,
  maxBarPx: number = 120,
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
  unit: DistanceUnit = 'metric',
): ScaleBarMetrics {
  const safeZoom = Math.max(0, Math.min(22, zoom));
  const safeMaxPx = Math.max(40, maxBarPx);
  const metersPerPx = (2 * Math.PI * planetRadiusMeters) / (512 * 2 ** safeZoom);
  const maxMeters = metersPerPx * safeMaxPx;

  if (unit === 'imperial') {
    const maxFeet = maxMeters * FEET_PER_METER;
    if (maxFeet < FEET_PER_MILE) {
      const snappedFeet = Math.max(1, Math.round(snap125Floor(maxFeet)));
      const snappedMeters = snappedFeet / FEET_PER_METER;
      const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
      return {
        metersPerPx,
        snappedMeters,
        widthPx,
        barWidthPx: widthPx,
        label: `${snappedFeet} ft`,
        unit,
      };
    }

    const maxMiles = maxFeet / FEET_PER_MILE;
    const snappedMiles = Math.max(1, Math.round(snap125Floor(maxMiles)));
    const snappedMeters = (snappedMiles * FEET_PER_MILE) / FEET_PER_METER;
    const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
    return {
      metersPerPx,
      snappedMeters,
      widthPx,
      barWidthPx: widthPx,
      label: `${snappedMiles} mi`,
      unit,
    };
  }

  const snappedMeters = Math.max(1, Math.round(snap125Floor(maxMeters)));
  const widthPx = Math.max(1, Math.round(snappedMeters / metersPerPx));
  const label = snappedMeters >= 1000 ? `${snappedMeters / 1000} km` : `${snappedMeters} m`;

  return {
    metersPerPx,
    snappedMeters,
    widthPx,
    barWidthPx: widthPx,
    label,
    unit,
  };
}

export function pickNextWorldSeed(currentSeed: number, rng: () => number = Math.random): number {
  let candidate = Math.floor(rng() * 899999) + 100000;
  if (candidate === currentSeed) {
    candidate = ((candidate - 100000 + 1) % 899999) + 100000;
  }
  return candidate;
}

export type CanonicalLandmassTemplate = (typeof CANONICAL_LANDMASS_TEMPLATES)[number];

export interface LandmassTemplateOption {
  id: CanonicalLandmassTemplate;
  label: string;
}

export const LANDMASS_TEMPLATE_OPTIONS: readonly LandmassTemplateOption[] = [
  { id: 'continents', label: 'Continents' },
  { id: 'old-world', label: 'Old World' },
  { id: 'pangea', label: 'Pangea' },
  { id: 'archipelago', label: 'Archipelago' },
  { id: 'shattered', label: 'Shattered' },
  { id: 'fractious', label: 'Fractious' },
  { id: 'mediterranean', label: 'Mediterranean' },
  { id: 'peninsula', label: 'Peninsula' },
  { id: 'isthmus', label: 'Isthmus' },
  { id: 'high-island', label: 'High Island' },
  { id: 'low-island', label: 'Low Island' },
  { id: 'volcano', label: 'Volcano' },
  { id: 'atoll', label: 'Atoll' },
  { id: 'taklamakan', label: 'Taklamakan' },
] as const;

export type CartographicOverlayId =
  | 'polities'
  | 'provinces'
  | 'municipalities'
  | 'religions'
  | 'languages'
  | 'cultures'
  | 'land-use'
  | 'borders'
  | 'biomes'
  | 'terrain'
  | 'volcanoes'
  | 'seismic-zones'
  | 'routes'
  | 'country-labels'
  | 'city-labels'
  | 'trains'
  | 'train-routes'
  | 'airships'
  | 'teleportation'
  | 'cells';

export interface CartographicOverlayDef {
  id: CartographicOverlayId;
  label: string;
  inputId: string;
  inputName: string;
  testId: string;
  layerIds: readonly string[];
}

export const CARTOGRAPHIC_OVERLAYS: readonly CartographicOverlayDef[] = [
  {
    id: 'polities',
    label: 'Realms',
    inputId: 'overlay-toggle-polities',
    inputName: 'overlayPolities',
    testId: 'overlay-toggle-polities',
    layerIds: ['polities'],
  },
  {
    id: 'provinces',
    label: 'Provinces',
    inputId: 'overlay-toggle-provinces',
    inputName: 'overlayProvinces',
    testId: 'overlay-toggle-provinces',
    layerIds: ['provinces', 'province-borders', 'province-labels'],
  },
  {
    id: 'municipalities',
    label: 'Municipalities',
    inputId: 'overlay-toggle-municipalities',
    inputName: 'overlayMunicipalities',
    testId: 'overlay-toggle-municipalities',
    layerIds: ['municipalities', 'municipality-borders', 'municipality-labels'],
  },
  {
    id: 'religions',
    label: 'Religions',
    inputId: 'overlay-toggle-religions',
    inputName: 'overlayReligions',
    testId: 'overlay-toggle-religions',
    layerIds: ['religions'],
  },
  {
    id: 'languages',
    label: 'Languages',
    inputId: 'overlay-toggle-languages',
    inputName: 'overlayLanguages',
    testId: 'overlay-toggle-languages',
    layerIds: ['languages'],
  },
  {
    id: 'cultures',
    label: 'Cultures',
    inputId: 'overlay-toggle-cultures',
    inputName: 'overlayCultures',
    testId: 'overlay-toggle-cultures',
    layerIds: ['cultures'],
  },
  {
    id: 'land-use',
    label: 'Land Use',
    inputId: 'overlay-toggle-land-use',
    inputName: 'overlayLandUse',
    testId: 'overlay-toggle-land-use',
    layerIds: ['land-use', 'rural-sites'],
  },
  {
    id: 'borders',
    label: 'Borders',
    inputId: 'overlay-toggle-borders',
    inputName: 'overlayBorders',
    testId: 'overlay-toggle-borders',
    layerIds: ['borders'],
  },
  {
    id: 'biomes',
    label: 'Biomes',
    inputId: 'overlay-toggle-biomes',
    inputName: 'overlayBiomes',
    testId: 'overlay-toggle-biomes',
    layerIds: ['biomes'],
  },
  {
    id: 'terrain',
    label: 'Relief',
    inputId: 'overlay-toggle-terrain',
    inputName: 'overlayTerrain',
    testId: 'overlay-toggle-terrain',
    layerIds: ['terrain'],
  },
  {
    id: 'volcanoes',
    label: 'Volcanoes',
    inputId: 'overlay-toggle-volcanoes',
    inputName: 'overlayVolcanoes',
    testId: 'overlay-toggle-volcanoes',
    layerIds: ['volcanoes'],
  },
  {
    id: 'seismic-zones',
    label: 'Seismic Zones',
    inputId: 'overlay-toggle-seismic-zones',
    inputName: 'overlaySeismicZones',
    testId: 'overlay-toggle-seismic-zones',
    layerIds: ['seismic-zones', 'fault-lines'],
  },
  {
    id: 'routes',
    label: 'Routes',
    inputId: 'overlay-toggle-routes',
    inputName: 'overlayRoutes',
    testId: 'overlay-toggle-routes',
    layerIds: ['routes'],
  },
  {
    id: 'country-labels',
    label: 'Country Labels',
    inputId: 'overlay-toggle-country-labels',
    inputName: 'overlayCountryLabels',
    testId: 'overlay-toggle-country-labels',
    layerIds: ['country-labels'],
  },
  {
    id: 'city-labels',
    label: 'City Labels',
    inputId: 'overlay-toggle-city-labels',
    inputName: 'overlayCityLabels',
    testId: 'overlay-toggle-city-labels',
    layerIds: ['city-labels', 'city-micro-labels'],
  },
  {
    id: 'trains',
    label: 'Rail',
    inputId: 'overlay-toggle-trains',
    inputName: 'overlayTrains',
    testId: 'overlay-toggle-trains',
    layerIds: ['rails'],
  },
  {
    id: 'train-routes',
    label: 'Train Routes',
    inputId: 'overlay-toggle-train-routes',
    inputName: 'overlayTrainRoutes',
    testId: 'overlay-toggle-train-routes',
    layerIds: ['rail-services'],
  },
  {
    id: 'airships',
    label: 'Airships',
    inputId: 'overlay-toggle-airships',
    inputName: 'overlayAirships',
    testId: 'overlay-toggle-airships',
    layerIds: ['airships'],
  },
  {
    id: 'teleportation',
    label: 'Teleportation',
    inputId: 'overlay-toggle-teleportation',
    inputName: 'overlayTeleportation',
    testId: 'overlay-toggle-teleportation',
    layerIds: ['teleportation'],
  },
  {
    id: 'cells',
    label: 'Cells',
    inputId: 'overlay-toggle-cells',
    inputName: 'overlayCells',
    testId: 'overlay-toggle-cells',
    layerIds: ['cells'],
  },
] as const;

export const OVERLAY_TRANSPORT_TECH_KEY: Partial<
  Record<CartographicOverlayId, keyof TransportTechParams>
> = {
  trains: 'rail',
  'train-routes': 'rail',
  airships: 'airship',
  teleportation: 'teleportation',
};

const TECTONIC_OVERLAY_IDS = new Set<CartographicOverlayId>(['volcanoes', 'seismic-zones']);

export function getVisibleOverlays(
  transportTech: TransportTechParams,
  hasTectonics: boolean = true,
): readonly CartographicOverlayDef[] {
  return CARTOGRAPHIC_OVERLAYS.filter((o) => {
    if (!hasTectonics && TECTONIC_OVERLAY_IDS.has(o.id)) return false;
    const key = OVERLAY_TRANSPORT_TECH_KEY[o.id];
    return key === undefined || transportTech[key];
  });
}

/** The on/off switches of transport tech (rail maturity and tunnels are settings, not switches). */
type TransportTechSwitch = 'rail' | 'airship' | 'teleportation';

export const LAYER_TRANSPORT_TECH_KEY: Partial<Record<string, TransportTechSwitch>> = {
  rails: 'rail',
  'rail-services': 'rail',
  airships: 'airship',
  teleportation: 'teleportation',
};

export function effectiveLayerVisibility(
  layerId: string,
  styleVisible: boolean,
  transportTech: TransportTechParams,
): boolean {
  const key = LAYER_TRANSPORT_TECH_KEY[layerId];
  return (key === undefined || transportTech[key]) && styleVisible;
}

export function applyTransportTechToStyle(
  style: MapStyleSpec,
  transportTech: TransportTechParams,
): MapStyleSpec {
  const cloned = structuredClone(style);
  for (const layer of cloned.layers) {
    layer.visible = effectiveLayerVisibility(layer.id, layer.visible !== false, transportTech);
  }
  return cloned;
}

export function isOverlayChecked(style: MapStyleSpec, overlayId: string): boolean {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return false;
  return def.layerIds.some((lid) => {
    const layer = style.layers.find((l) => l.id === lid);
    return layer ? layer.visible !== false : false;
  });
}

export function applyOverlayVisibility(
  style: MapStyleSpec,
  overlayId: string,
  visible: boolean,
): string[] {
  const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === overlayId);
  if (!def) return [];
  const mutated: string[] = [];

  for (const lid of def.layerIds) {
    const layer = style.layers.find((l) => l.id === lid);
    if (layer) {
      layer.visible = visible;
      mutated.push(lid);
    }
  }

  if (overlayId === 'terrain' && style.id === 'hypsometric-relief') {
    const landmass = style.layers.find((l) => l.id === 'landmass');
    if (landmass && landmass.visible === false) {
      landmass.visible = true;
      mutated.push('landmass');
    }
  }

  return mutated;
}

export interface ScreenCameraSnapshot {
  centerLon: number;
  centerLat: number;
  zoom: number;
  widthPx: number;
  heightPx: number;
}

export function projectLonLatToScreen(
  lon: number,
  lat: number,
  camera: ScreenCameraSnapshot,
): [number, number] {
  const wp = 512 * 2 ** camera.zoom;
  const [cx, cy] = lonLatToMercatorNormalized(camera.centerLon, camera.centerLat);
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  return [(nx - cx) * wp + camera.widthPx * 0.5, (ny - cy) * wp + camera.heightPx * 0.5];
}

export function pickCanvasInspectableSettlement(
  settlements: readonly Settlement[],
  camera: ScreenCameraSnapshot,
  safeLeftPx: number = 360,
): Settlement | null {
  if (settlements.length === 0) return null;
  const isUnobstructed = (s: Settlement): boolean => {
    const [sx, sy] = projectLonLatToScreen(s.lon, s.lat, camera);
    return (
      sx >= safeLeftPx &&
      sx <= camera.widthPx - 32 &&
      sy >= 24 &&
      sy <= camera.heightPx - 60
    );
  };
  const capitals = settlements.filter((s) => s.administrativeTier === 'capital');
  return (
    capitals.find(isUnobstructed) ??
    settlements.find(isUnobstructed) ??
    capitals[0] ??
    settlements[0] ??
    null
  );
}

const TIME_UNIFORM_RE = /\bu_time\b/;

export interface BiomeGuideEntry {
  id: Biome;
  label: string;
  swatchHex: string;
  description: string;
}

const BIOME_METADATA: Record<Biome, { swatchHex: string; description: string }> = {
  ocean: {
    swatchHex: '#4971a5',
    description:
      'Open marine waters shaped by continental shelves, deep basins, and wind-driven currents.',
  },
  lake: {
    swatchHex: '#5b88bb',
    description:
      'Inland freshwater or endorheic salt basins fed by surrounding upland watersheds.',
  },
  ice: {
    swatchHex: '#e8f1f6',
    description:
      'Permanent glaciers and polar ice caps locked in year-round sub-zero temperatures.',
  },
  tundra: {
    swatchHex: '#bbc1ac',
    description:
      'Treeless subpolar plains of mosses, sedges, and dwarf shrubs underlain by permafrost.',
  },
  'boreal-forest': {
    swatchHex: '#558165',
    description:
      'Cold high-latitude taiga of spruce, fir, and pine adapted to long snowy winters.',
  },
  'temperate-rainforest': {
    swatchHex: '#447e62',
    description:
      'Cool, mist-shrouded coastal conifer and broadleaf forests drenched by heavy onshore rain.',
  },
  'temperate-deciduous-forest': {
    swatchHex: '#74a26b',
    description:
      'Mid-latitude broadleaf woodlands of oak, beech, and maple with four distinct seasons.',
  },
  'temperate-grassland': {
    swatchHex: '#b6cb88',
    description:
      'Fertile continental prairies and steppes where seasonal moisture favors grasses over trees.',
  },
  'mediterranean-scrub': {
    swatchHex: '#c3b981',
    description:
      'Sunlit coastal chaparral and olive-oak woodlands adapted to mild wet winters and dry summers.',
  },
  desert: {
    swatchHex: '#e7d5a2',
    description:
      'Arid rain-shadow basins and subtropical ergs where evaporation far exceeds scarce rainfall.',
  },
  savanna: {
    swatchHex: '#d1c380',
    description:
      'Warm tropical grasslands dotted with drought-hardy trees across alternating wet and dry seasons.',
  },
  'tropical-seasonal-forest': {
    swatchHex: '#5d985d',
    description:
      'Monsoon woodlands whose canopy flushes in heavy summer rains and thins through the dry season.',
  },
  'tropical-rainforest': {
    swatchHex: '#39794f',
    description:
      'Dense, multi-layered equatorial jungle sustained by year-round warmth and abundant rainfall.',
  },
  wetland: {
    swatchHex: '#5d9386',
    description:
      'Waterlogged floodplains, deltas, and marshes saturated by slow drainage and high river runoff.',
  },
  alpine: {
    swatchHex: '#b9b4ad',
    description:
      'Wind-scoured high-altitude crags and meadows rising above the mountain treeline.',
  },
};

export const BIOME_GUIDE_ENTRIES: readonly BiomeGuideEntry[] = BIOMES.map((id) => ({
  id,
  label: formatSlugLabel(id),
  swatchHex: BIOME_METADATA[id].swatchHex,
  description: BIOME_METADATA[id].description,
}));

export function styleUsesTimeUniform(style: MapStyleSpec): boolean {
  for (const layer of style.layers) {
    if (layer.visible === false) continue;
    if (layer.vertexShader && TIME_UNIFORM_RE.test(layer.vertexShader)) return true;
    if (layer.fragmentShader && TIME_UNIFORM_RE.test(layer.fragmentShader)) return true;
  }
  for (const pass of style.postProcess ?? []) {
    if (pass.enabled === false) continue;
    if (TIME_UNIFORM_RE.test(pass.fragmentShader)) return true;
  }
  return false;
}

export { TRAVEL_MODES, type TravelMode, type TravelSpeedsKmh };

export const TRAVEL_MODE_TRANSPORT_TECH_KEY: Partial<
  Record<TravelMode, keyof TransportTechParams>
> = {
  rail: 'rail',
  airship: 'airship',
};

export function getVisibleTravelModes(
  transportTech: TransportTechParams,
): readonly TravelMode[] {
  return TRAVEL_MODES.filter((m) => {
    const key = TRAVEL_MODE_TRANSPORT_TECH_KEY[m];
    return key === undefined || transportTech[key];
  });
}

export const TRAVEL_MODE_LABELS: Record<TravelMode, string> = {
  sea: 'Sea',
  river: 'River',
  trail: 'Trail',
  'unpaved-road': 'Unpaved',
  'paved-road': 'Paved',
  rail: 'Rail',
  airship: 'Airship',
};

export { DEFAULT_TRAVEL_SPEEDS_KMH };

export const MIN_TRAVEL_SPEED_KMH = 1;
export const MAX_TRAVEL_SPEED_KMH = 2000;
export const KM_PER_MILE = 1.609344;

export function kmhToDisplay(kmh: number, unit: DistanceUnit): number {
  const v = unit === 'imperial' ? kmh / KM_PER_MILE : kmh;
  return Math.max(1, Math.round(v));
}

export function displayToKmh(value: number, unit: DistanceUnit): number {
  return unit === 'imperial' ? value * KM_PER_MILE : value;
}

export function formatSpeedUnit(unit: DistanceUnit): 'km/h' | 'mph' {
  return unit === 'imperial' ? 'mph' : 'km/h';
}

/**
 * Parse a travel-speed draft typed in the given display unit, rounding to the
 * nearest integer speed. Returns km/h, or null when the draft is not a finite
 * number, rounds below 1, or falls outside [MIN_TRAVEL_SPEED_KMH, MAX_TRAVEL_SPEED_KMH]
 * after conversion (spec §4: invalid input reverts rather than clamping).
 */
export function parseSpeedDraft(draft: string, unit: DistanceUnit): number | null {
  const t = draft.trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v)) return null;
  const rounded = Math.round(v);
  if (rounded < 1) return null;
  const kmh = displayToKmh(rounded, unit);
  return kmh >= MIN_TRAVEL_SPEED_KMH && kmh <= MAX_TRAVEL_SPEED_KMH ? kmh : null;
}

export function parseCountDraft(draft: string, min: number, max: number): number | null {
  const t = draft.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

/**
 * Formats purely in-world secondary metadata for a language: classical/extinct status and dialect
 * lineage (e.g. "Dialect of Tirilmic", "Classical"). Never leaks Earth-coded sound preset labels.
 */
export function formatLanguageMeta(
  lang: Language,
  allLanguages: readonly Language[],
): string {
  const parts: string[] = [];
  if (lang.status === 'liturgical') {
    parts.push('Classical');
  } else if (lang.status === 'extinct') {
    parts.push('Extinct');
  }
  if (lang.kind === 'dialect') {
    const parent =
      lang.parentLanguageId != null
        ? allLanguages.find((l) => l.id === lang.parentLanguageId)
        : undefined;
    parts.push(parent ? `Dialect of ${parent.name}` : 'Dialect');
  }
  return parts.join(' · ');
}

/**
 * Computes the population-weighted dominant living spoken language across a polity's settlements
 * for display when a polity has no de jure official language (`officialLanguageIds` is empty).
 */
export function resolveDeFactoPolityLanguage(
  polity: Polity,
  settlements: readonly Settlement[],
  languages: readonly Language[],
): Language | null {
  const livingById = new Map<number, Language>();
  for (const l of languages) {
    if (l.status === 'living') livingById.set(l.id, l);
  }
  if (livingById.size === 0) return null;

  const totals = new Map<number, number>();
  for (const s of settlements) {
    if (s.polityId !== polity.id || !s.languageShares) continue;
    const pop = Math.max(1, s.population);
    for (const [key, share] of Object.entries(s.languageShares)) {
      if (!(share > 0)) continue;
      const lid = Number(key);
      if (!livingById.has(lid)) continue;
      totals.set(lid, (totals.get(lid) ?? 0) + pop * share);
    }
  }

  let bestId = -1;
  let bestScore = -1;
  for (const [lid, score] of totals) {
    if (score > bestScore || (score === bestScore && (bestId < 0 || lid < bestId))) {
      bestScore = score;
      bestId = lid;
    }
  }
  return bestId >= 0 ? (livingById.get(bestId) ?? null) : null;
}

export interface StreetBuildingReligion {
  label: string;
  religion: Religion | null;
}

function matchReligionByTag(tag: string, religions: readonly Religion[]): Religion | null {
  for (const r of religions) {
    if (r.name === tag) return r;
  }
  for (const r of religions) {
    if (tag.endsWith(`(${r.name})`)) return r;
  }
  return null;
}

function dominantSettlementReligion(
  settlement: Settlement,
  religions: readonly Religion[],
): Religion | null {
  if (religions.length === 0 || !settlement.religionShares) return null;
  const byId = new Map(religions.map((r) => [r.id, r]));
  let best: Religion | null = null;
  let bestShare = -1;
  for (const [k, share] of Object.entries(settlement.religionShares)) {
    if (!(share > 0)) continue;
    const rel = byId.get(Number(k));
    if (!rel) continue;
    if (share > bestShare || (share === bestShare && best && rel.id < best.id)) {
      bestShare = share;
      best = rel;
    }
  }
  return best;
}

const RELIGIOUS_LANDMARK_KINDS = new Set(['temple', 'shrine', 'monastery', 'necropolis']);

/**
 * Resolves the dedicated religion (and matched `Religion` record) for an inspected religious
 * landmark or shrine building in a city street view. Returns `null` for non-religious structures.
 */
export function resolveStreetBuildingReligion(
  settlement: Settlement,
  religions: readonly Religion[],
  opts: {
    institutionId?: string | null;
    landmarkKind?: string | null;
    buildingKind?: string | null;
    wardId?: string | null;
  },
): StreetBuildingReligion | null {
  if (opts.institutionId) {
    const inst = settlement.institutions.find((i) => i.id === opts.institutionId);
    if (inst) {
      if (inst.domain !== 'religious') return null;
      if (inst.tag) {
        return {
          label: inst.tag,
          religion: matchReligionByTag(inst.tag, religions),
        };
      }
      const dom = dominantSettlementReligion(settlement, religions);
      return dom ? { label: dom.name, religion: dom } : null;
    }
    // Style-signature religious landmarks (`sig-*`) are synthesized without a matching settlement institution
    if (!opts.landmarkKind || !RELIGIOUS_LANDMARK_KINDS.has(opts.landmarkKind)) return null;
  } else if (opts.buildingKind !== 'shrine') {
    return null;
  }

  if (opts.wardId) {
    const wardInst = settlement.institutions.find(
      (i) => i.domain === 'religious' && i.anchoredWardId === opts.wardId && i.tag,
    );
    if (wardInst?.tag) {
      return {
        label: wardInst.tag,
        religion: matchReligionByTag(wardInst.tag, religions),
      };
    }
  }
  const dom = dominantSettlementReligion(settlement, religions);
  if (dom) return { label: dom.name, religion: dom };
  const anyRelInst = settlement.institutions.find((i) => i.domain === 'religious' && i.tag);
  if (anyRelInst?.tag) {
    return {
      label: anyRelInst.tag,
      religion: matchReligionByTag(anyRelInst.tag, religions),
    };
  }

  return null;
}

const HYPHENATED_STYLE_LABELS: Partial<Record<ArchitecturalStyle, string>> = {
  'greco-roman': 'Greco-Roman',
};

/** Formats an architectural style slug cleanly, preserving hyphenated proper compounds. */
export function formatStyleLabel(style: ArchitecturalStyle): string {
  return HYPHENATED_STYLE_LABELS[style] ?? formatSlugLabel(style);
}

/**
 * Formats a settlement's architectural heritage in plain English (never exposing raw enum jargon).
 */
export function formatArchitectureHeritage(
  arch: SettlementArchitecture,
  cultures: readonly Culture[],
): string {
  const primary = formatStyleLabel(arch.primaryStyle);
  const subStyle = arch.substrateStyle ? formatStyleLabel(arch.substrateStyle) : null;
  const subCulture =
    arch.substrateCultureId !== undefined
      ? cultures.find((c) => c.id === arch.substrateCultureId)
      : undefined;
  const subSuffix = subCulture ? ` (${subCulture.name})` : '';

  switch (arch.layeringMode) {
    case 'conquest-overlay':
      return subStyle ? `${primary} over ${subStyle}${subSuffix}` : primary;
    case 'dual-city':
      return subStyle ? `${primary} citadel over ${subStyle}${subSuffix}` : primary;
    case 'reoccupied-ruin':
      return subStyle ? `${primary} inside ${subStyle} ruins${subSuffix}` : primary;
    case 'syncretic':
      return subStyle ? `${primary} & ${subStyle} blend` : primary;
    case 'native':
    default:
      return primary;
  }
}

const WARD_TAG_LABELS: Record<WardCultureTag, string> = {
  'foreign-quarter': 'Foreign Quarter',
  'citadel-enclave': 'Citadel Enclave',
  'old-town': 'Old Town',
};

/** Formats a ward's palimpsest cultural role chip in plain English. */
export function formatWardCultureTag(
  tag: WardCultureTag,
  cultureId: number | undefined,
  cultures: readonly Culture[],
): string {
  const label = WARD_TAG_LABELS[tag];
  if (cultureId === undefined) return label;
  const culture = cultures.find((c) => c.id === cultureId);
  return culture ? `${label} · ${culture.name}` : label;
}

/** Formats an open-ground cultural substrate note in plain English. */
export function formatSubstrateSummary(sub: { culture: Culture; strength: number }): string {
  const c = sub.culture;
  const styleLabel = c.architecturalStyle ? formatStyleLabel(c.architecturalStyle) : 'Ancient';
  const status = c.status ?? 'living';
  if (status === 'extinct') {
    return `Ancient substrate: ${c.name} (Extinct · ${styleLabel})`;
  }
  if (status === 'subsumed') {
    return `Former heartland: ${c.name} (Subsumed · ${styleLabel})`;
  }
  return `Former heartland: ${c.name} (${styleLabel})`;
}
