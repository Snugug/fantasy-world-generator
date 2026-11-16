import {
  BIOMES,
  CANONICAL_LANDMASS_TEMPLATES,
  CLIMATE_BAND_IDS,
  DEFAULT_TARGET_CELL_COUNT,
  EARTH_RADIUS_METERS,
  lonLatToMercatorNormalized,
  MAP_FORMAT_IDS,
  MAP_ORIENTATIONS,
  MAX_MAP_WIDTH_KM,
  MAX_MERCATOR_LAT,
  MIN_MAP_WIDTH_KM,
  type Biome,
  type ClimateBandId,
  type LandmassTemplate,
  type MapFormatId,
  type MapOrientation,
  type Settlement,
} from '@fantasy-maps/core';
import { BUILT_IN_STYLES, type MapStyleSpec } from '@fantasy-maps/renderer';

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
  | 'borders'
  | 'biomes'
  | 'terrain'
  | 'routes'
  | 'country-labels'
  | 'city-labels'
  | 'trains'
  | 'airships'
  | 'teleportation';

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
    label: 'Political Realms',
    inputId: 'overlay-toggle-polities',
    inputName: 'overlayPolities',
    testId: 'overlay-toggle-polities',
    layerIds: ['polities'],
  },
  {
    id: 'borders',
    label: 'Realm Borders',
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
    label: 'Relief Shading',
    inputId: 'overlay-toggle-terrain',
    inputName: 'overlayTerrain',
    testId: 'overlay-toggle-terrain',
    layerIds: ['terrain'],
  },
  {
    id: 'routes',
    label: 'Roads & Sea Lanes',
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
    layerIds: ['settlements', 'city-labels'],
  },
  {
    id: 'trains',
    label: 'Trains & Railways',
    inputId: 'overlay-toggle-trains',
    inputName: 'overlayTrains',
    testId: 'overlay-toggle-trains',
    layerIds: ['rails'],
  },
  {
    id: 'airships',
    label: 'Airship Skyways',
    inputId: 'overlay-toggle-airships',
    inputName: 'overlayAirships',
    testId: 'overlay-toggle-airships',
    layerIds: ['airships'],
  },
  {
    id: 'teleportation',
    label: 'Teleportation Circles',
    inputId: 'overlay-toggle-teleportation',
    inputName: 'overlayTeleportation',
    testId: 'overlay-toggle-teleportation',
    layerIds: ['teleportation'],
  },
] as const;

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

export interface CameraBookmark {
  lat: number;
  lon: number;
  z: number;
}

export interface StudioUrlParams {
  seed?: number;
  seedLocked?: boolean;
  template?: LandmassTemplate;
  formatId?: MapFormatId;
  orientation?: MapOrientation;
  rotationQuarterTurns?: 0 | 1 | 2 | 3;
  mapWidthKm?: number;
  climateBand?: ClimateBandId;
  temperatureOffsetC?: number;
  styleId?: string;
  distanceUnit?: DistanceUnit;
  tempUnit?: TemperatureUnit;
  targetCellCount?: number;
  camera?: CameraBookmark;
}

const VALID_TEMPLATES = new Set<string>(CANONICAL_LANDMASS_TEMPLATES);
const VALID_FORMATS = new Set<string>(MAP_FORMAT_IDS);
const VALID_ORIENTATIONS = new Set<string>(MAP_ORIENTATIONS);
const VALID_CLIMATES = new Set<string>(CLIMATE_BAND_IDS);
const VALID_STYLES = new Set<string>(BUILT_IN_STYLES.map((s) => s.id));
const VALID_DISTANCE_UNITS = new Set<string>(DISTANCE_UNITS);
const VALID_TEMP_UNITS = new Set<string>(TEMPERATURE_UNITS);

export function parseStudioUrlParams(search: string): StudioUrlParams {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(raw);
  const out: StudioUrlParams = {};

  const seedRaw = params.get('seed');
  if (seedRaw !== null && /^\d+$/.test(seedRaw)) {
    const n = Number(seedRaw);
    if (Number.isSafeInteger(n) && n >= 0 && n <= 0xffffffff) {
      out.seed = n >>> 0;
    }
  }

  const lockedRaw = params.get('locked');
  if (lockedRaw === '1' || lockedRaw === 'true') {
    out.seedLocked = true;
  } else if (lockedRaw === '0' || lockedRaw === 'false') {
    out.seedLocked = false;
  }

  const tplRaw = params.get('tpl');
  if (tplRaw && VALID_TEMPLATES.has(tplRaw)) {
    out.template = tplRaw as LandmassTemplate;
  }

  const fmtRaw = params.get('fmt');
  if (fmtRaw && VALID_FORMATS.has(fmtRaw)) {
    out.formatId = fmtRaw as MapFormatId;
  }

  const orientRaw = params.get('orient');
  if (orientRaw && VALID_ORIENTATIONS.has(orientRaw)) {
    out.orientation = orientRaw as MapOrientation;
  }

  const rotRaw = params.get('rot');
  if (rotRaw === '0' || rotRaw === '1' || rotRaw === '2' || rotRaw === '3') {
    out.rotationQuarterTurns = Number(rotRaw) as 0 | 1 | 2 | 3;
    out.orientation = out.rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
  }

  const widthRaw = params.get('width');
  if (widthRaw !== null && widthRaw.trim() !== '') {
    const w = Number(widthRaw);
    if (Number.isFinite(w) && w >= MIN_MAP_WIDTH_KM && w <= MAX_MAP_WIDTH_KM) {
      out.mapWidthKm = Math.round(w);
    }
  }

  const climateRaw = params.get('climate');
  if (climateRaw && VALID_CLIMATES.has(climateRaw)) {
    out.climateBand = climateRaw as ClimateBandId;
  }

  const tempRaw = params.get('temp');
  if (tempRaw !== null && tempRaw.trim() !== '') {
    const t = Number(tempRaw);
    if (Number.isFinite(t) && t >= -20 && t <= 20) {
      out.temperatureOffsetC = Math.round(t * 10) / 10;
    }
  }

  const styleRaw = params.get('style');
  if (styleRaw && VALID_STYLES.has(styleRaw)) {
    out.styleId = styleRaw;
  }

  const dunitRaw = params.get('dunit');
  if (dunitRaw && VALID_DISTANCE_UNITS.has(dunitRaw)) {
    out.distanceUnit = dunitRaw as DistanceUnit;
  }

  const tunitRaw = params.get('tunit');
  if (tunitRaw && VALID_TEMP_UNITS.has(tunitRaw)) {
    out.tempUnit = tunitRaw as TemperatureUnit;
  }

  const cellsRaw = params.get('cells');
  if (cellsRaw !== null && /^\d+$/.test(cellsRaw)) {
    const c = Number(cellsRaw);
    if (Number.isSafeInteger(c) && c >= 1000 && c <= 200_000) {
      out.targetCellCount = c;
    }
  }

  const latRaw = params.get('lat');
  const lonRaw = params.get('lon');
  const zRaw = params.get('z');
  if (
    latRaw !== null &&
    lonRaw !== null &&
    zRaw !== null &&
    latRaw.trim() !== '' &&
    lonRaw.trim() !== '' &&
    zRaw.trim() !== ''
  ) {
    const lat = Number(latRaw);
    const lon = Number(lonRaw);
    const z = Number(zRaw);
    if (
      Number.isFinite(lat) &&
      lat >= -MAX_MERCATOR_LAT &&
      lat <= MAX_MERCATOR_LAT &&
      Number.isFinite(lon) &&
      lon >= -180 &&
      lon <= 180 &&
      Number.isFinite(z) &&
      z >= 1 &&
      z <= 20
    ) {
      out.camera = { lat, lon, z };
    }
  }

  return out;
}

export function serializeStudioUrlParams(state: StudioUrlParams): string {
  const params = new URLSearchParams();

  if (state.seed !== undefined && Number.isFinite(state.seed)) {
    params.set('seed', String(Math.trunc(state.seed) >>> 0));
  }
  if (state.seedLocked) {
    params.set('locked', '1');
  }
  if (state.template && VALID_TEMPLATES.has(state.template)) {
    params.set('tpl', state.template);
  }
  if (state.formatId && VALID_FORMATS.has(state.formatId)) {
    params.set('fmt', state.formatId);
  }
  if (state.orientation && VALID_ORIENTATIONS.has(state.orientation)) {
    params.set('orient', state.orientation);
  }
  if (state.rotationQuarterTurns === 2 || state.rotationQuarterTurns === 3) {
    params.set('rot', String(state.rotationQuarterTurns));
  }
  if (state.mapWidthKm !== undefined && Number.isFinite(state.mapWidthKm)) {
    params.set('width', String(Math.round(state.mapWidthKm)));
  }
  if (state.climateBand && VALID_CLIMATES.has(state.climateBand)) {
    params.set('climate', state.climateBand);
  }
  if (state.temperatureOffsetC !== undefined && Number.isFinite(state.temperatureOffsetC)) {
    params.set('temp', String(state.temperatureOffsetC));
  }
  if (state.styleId && VALID_STYLES.has(state.styleId)) {
    params.set('style', state.styleId);
  }
  if (state.distanceUnit && VALID_DISTANCE_UNITS.has(state.distanceUnit)) {
    params.set('dunit', state.distanceUnit);
  }
  if (state.tempUnit && VALID_TEMP_UNITS.has(state.tempUnit)) {
    params.set('tunit', state.tempUnit);
  }
  if (
    state.targetCellCount !== undefined &&
    Number.isFinite(state.targetCellCount) &&
    state.targetCellCount !== DEFAULT_TARGET_CELL_COUNT
  ) {
    params.set('cells', String(Math.round(state.targetCellCount)));
  }
  if (
    state.camera &&
    Number.isFinite(state.camera.lat) &&
    Number.isFinite(state.camera.lon) &&
    Number.isFinite(state.camera.z)
  ) {
    const safeLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, state.camera.lat));
    const safeLon = Math.max(-180, Math.min(180, state.camera.lon));
    const safeZ = Math.max(1, Math.min(20, state.camera.z));
    params.set('lat', safeLat.toFixed(4));
    params.set('lon', safeLon.toFixed(4));
    params.set('z', safeZ.toFixed(2));
  }

  return params.toString();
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
