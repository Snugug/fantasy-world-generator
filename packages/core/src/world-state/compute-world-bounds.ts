// `LandmassTemplate`, `MapFormatId`, `MapOrientation`, `MapAspectId`, `MapAspectPreset`, `getFormatLandscapeRatio` and what goes with them.
import { degToRad, EARTH_RADIUS_METERS, type GeoBounds, lonLatToMercatorNormalized, mercatorNormalizedToLonLat } from '../geo.js';
import type { WorldTone } from '../ontology.js';

export const PIN_ELEVATION = 1 << 0;

export const PIN_CLIMATE = 1 << 1;

export const PIN_BIOME = 1 << 2;

export const PIN_POLITY = 1 << 3;

export const PIN_CULTURE = 1 << 4;

export const PIN_RELIGION = 1 << 5;

export const PIN_LANGUAGE = 1 << 6;

export const PIN_PROVINCE = 1 << 7;

export const PIN_MUNICIPALITY = 1 << 8;

export const PIN_RURAL_LAND_USE = 1 << 9;

export const DEFAULT_TARGET_CELL_COUNT = 32_000;

export const MIN_MAP_WIDTH_KM = 400;

export const MAX_MAP_WIDTH_KM = 12_000;

export const DEFAULT_MAP_WIDTH_KM = 3_200;

export const CANONICAL_LANDMASS_TEMPLATES = [
  'continents',
  'old-world',
  'pangea',
  'archipelago',
  'shattered',
  'fractious',
  'mediterranean',
  'peninsula',
  'isthmus',
  'high-island',
  'low-island',
  'volcano',
  'atoll',
  'taklamakan',
] as const;

export const LANDMASS_TEMPLATES = [
  ...CANONICAL_LANDMASS_TEMPLATES,
  'continent',
  'inland-sea',
] as const;

export type LandmassTemplate = (typeof LANDMASS_TEMPLATES)[number];

export const MAP_FORMAT_IDS = ['16:9', '4:3', 'a4', 'letter'] as const;

export type MapFormatId = (typeof MAP_FORMAT_IDS)[number];

export const MAP_ORIENTATIONS = ['landscape', 'portrait'] as const;

export type MapOrientation = (typeof MAP_ORIENTATIONS)[number];

export const MAP_ASPECT_IDS = [
  '16:9',
  '9:16',
  '4:3',
  '3:4',
  'a4-landscape',
  'a4-portrait',
  'letter-landscape',
  'letter-portrait',
] as const;

export type MapAspectId = (typeof MAP_ASPECT_IDS)[number];

export interface MapAspectPreset {
  id: MapAspectId;
  format: MapFormatId;
  orientation: MapOrientation;
  label: string;
  sizeLabel: string;
  ratio: number; // Mercator width / height
}

export const MAP_ASPECT_PRESETS: readonly MapAspectPreset[] = [
  { id: '16:9', format: '16:9', orientation: 'landscape', label: '16:9 Widescreen', sizeLabel: '16 : 9', ratio: 16 / 9 },
  { id: '9:16', format: '16:9', orientation: 'portrait', label: '9:16 Portrait', sizeLabel: '9 : 16', ratio: 9 / 16 },
  { id: '4:3', format: '4:3', orientation: 'landscape', label: '4:3 Classic Atlas', sizeLabel: '4 : 3', ratio: 4 / 3 },
  { id: '3:4', format: '4:3', orientation: 'portrait', label: '3:4 Portrait', sizeLabel: '3 : 4', ratio: 3 / 4 },
  { id: 'a4-landscape', format: 'a4', orientation: 'landscape', label: 'A4 Landscape', sizeLabel: '297 × 210 mm', ratio: Math.SQRT2 },
  { id: 'a4-portrait', format: 'a4', orientation: 'portrait', label: 'A4 Portrait', sizeLabel: '210 × 297 mm', ratio: 1 / Math.SQRT2 },
  { id: 'letter-landscape', format: 'letter', orientation: 'landscape', label: 'Letter Landscape', sizeLabel: '11 × 8.5 in', ratio: 11 / 8.5 },
  { id: 'letter-portrait', format: 'letter', orientation: 'portrait', label: 'Letter Portrait', sizeLabel: '8.5 × 11 in', ratio: 8.5 / 11 },
] as const;

export function getFormatLandscapeRatio(formatId: MapFormatId): number {
  switch (formatId) {
    case '16:9':
      return 16 / 9;
    case '4:3':
      return 4 / 3;
    case 'a4':
      return Math.SQRT2;
    case 'letter':
      return 11 / 8.5;
  }
}

export function resolveAspectId(
  format: MapFormatId,
  orientation: MapOrientation,
): MapAspectId {
  const found = MAP_ASPECT_PRESETS.find(
    (p) => p.format === format && p.orientation === orientation,
  );
  return found ? found.id : '16:9';
}

export function decomposeAspectId(aspect: MapAspectId): {
  format: MapFormatId;
  orientation: MapOrientation;
} {
  const found = MAP_ASPECT_PRESETS.find((p) => p.id === aspect);
  return found
    ? { format: found.format, orientation: found.orientation }
    : { format: '16:9', orientation: 'landscape' };
}

export const CLIMATE_BAND_IDS = [
  'polar',
  'subarctic',
  'temperate',
  'subtropical',
  'tropical',
  'equatorial',
  'tropical-south',
  'subtropical-south',
  'temperate-south',
  'subantarctic',
  'polar-south',
] as const;

export type ClimateBandId = (typeof CLIMATE_BAND_IDS)[number];

export interface ClimateBandPreset {
  id: ClimateBandId;
  label: string;
  centerLat: number;
}

export const CLIMATE_BAND_PRESETS: readonly ClimateBandPreset[] = [
  { id: 'polar', label: 'Polar (68°N)', centerLat: 68 },
  { id: 'subarctic', label: 'Subarctic (57°N)', centerLat: 57 },
  { id: 'temperate', label: 'Temperate (41°N)', centerLat: 41 },
  { id: 'subtropical', label: 'Subtropical (28°N)', centerLat: 28 },
  { id: 'tropical', label: 'Tropical (16°N)', centerLat: 16 },
  { id: 'equatorial', label: 'Equatorial (0°)', centerLat: 0 },
  { id: 'tropical-south', label: 'Tropical (16°S)', centerLat: -16 },
  { id: 'subtropical-south', label: 'Subtropical (28°S)', centerLat: -28 },
  { id: 'temperate-south', label: 'Temperate (41°S)', centerLat: -41 },
  { id: 'subantarctic', label: 'Subantarctic (57°S)', centerLat: -57 },
  { id: 'polar-south', label: 'Polar (68°S)', centerLat: -68 },
] as const;

export function getClimateBandCenterLat(band: ClimateBandId): number {
  return CLIMATE_BAND_PRESETS.find((b) => b.id === band)?.centerLat ?? 41;
}

export interface WorldBoundsOptions {
  aspect?: MapAspectId | number;
  mapWidthKm?: number;
  climateBand?: ClimateBandId;
  centerLon?: number;
  centerLat?: number;
  planetRadiusMeters?: number;
}

export function computeWorldBounds(options: WorldBoundsOptions = {}): GeoBounds {
  const {
    aspect = '16:9',
    mapWidthKm = DEFAULT_MAP_WIDTH_KM,
    climateBand = 'temperate',
    centerLon = 0,
    centerLat,
    planetRadiusMeters = EARTH_RADIUS_METERS,
  } = options;

  const ratio =
    typeof aspect === 'number'
      ? Math.max(0.25, Math.min(4.0, aspect))
      : (MAP_ASPECT_PRESETS.find((p) => p.id === aspect)?.ratio ?? 16 / 9);

  const effectiveLat = centerLat ?? getClimateBandCenterLat(climateBand);
  const clampedWidthKm = Math.max(MIN_MAP_WIDTH_KM, Math.min(MAX_MAP_WIDTH_KM, mapWidthKm));

  const parallelCircumferenceMeters =
    2 * Math.PI * planetRadiusMeters * Math.max(0.24, Math.cos(degToRad(effectiveLat)));
  const rawSpanNx = (clampedWidthKm * 1000) / parallelCircumferenceMeters;
  const rawSpanNy = rawSpanNx / ratio;

  // Keep Mercator sheet strictly within [-79.8°, +79.8°] and <= 324° lon while preserving exact sheet ratio
  const maxSpanNx = 0.90;
  const maxSpanNy = 0.72;
  const clampScale = Math.min(1, maxSpanNx / rawSpanNx, maxSpanNy / rawSpanNy);
  const spanNx = rawSpanNx * clampScale;
  const spanNy = rawSpanNy * clampScale;

  const [cx, rawCy] = lonLatToMercatorNormalized(centerLon, effectiveLat);
  const minAllowedCy = 0.09 + spanNy * 0.5;
  const maxAllowedCy = 0.91 - spanNy * 0.5;
  const cy = Math.max(minAllowedCy, Math.min(maxAllowedCy, rawCy));

  const [minLon, maxLat] = mercatorNormalizedToLonLat(cx - spanNx * 0.5, cy - spanNy * 0.5);
  const [maxLon, minLat] = mercatorNormalizedToLonLat(cx + spanNx * 0.5, cy + spanNy * 0.5);
  return {
    minLon: Math.round(minLon * 1000) / 1000,
    minLat: Math.round(minLat * 1000) / 1000,
    maxLon: Math.round(maxLon * 1000) / 1000,
    maxLat: Math.round(maxLat * 1000) / 1000,
  };
}

export function computeBoundsForAspect(
  aspect: MapAspectId | number,
  centerLon: number = 0,
  centerLat: number = 41,
): GeoBounds {
  const ratio =
    typeof aspect === 'number'
      ? Math.max(0.25, Math.min(4.0, aspect))
      : (MAP_ASPECT_PRESETS.find((p) => p.id === aspect)?.ratio ?? 16 / 9);
  const baseMercatorArea = 0.015625; // (1/8)^2 constant Mercator sheet area so cell density stays invariant
  const spanNx = Math.sqrt(baseMercatorArea * ratio);
  const spanNy = Math.sqrt(baseMercatorArea / ratio);
  const [cx, cy] = lonLatToMercatorNormalized(centerLon, centerLat);
  const [minLon, maxLat] = mercatorNormalizedToLonLat(cx - spanNx * 0.5, cy - spanNy * 0.5);
  const [maxLon, minLat] = mercatorNormalizedToLonLat(cx + spanNx * 0.5, cy + spanNy * 0.5);
  return {
    minLon: Math.round(minLon * 1000) / 1000,
    minLat: Math.round(minLat * 1000) / 1000,
    maxLon: Math.round(maxLon * 1000) / 1000,
    maxLat: Math.round(maxLat * 1000) / 1000,
  };
}

export type SettlementCountParam = number | 'auto';

export interface TransportTechParams {
  rail: boolean;
  airship: boolean;
  teleportation: boolean;
  /** Whether a railway may tunnel through ground too steep to climb in the open. */
  railTunnels: boolean;
  /**
   * How far the railway age has run, 0 (rail is new) to 1 (mature). It sets how much main-line
   * rail a polity has against its paved road, and how long a tunnel can be.
   */
  railMaturity: number;
}

export const DEFAULT_TRANSPORT_TECH: Readonly<TransportTechParams> = {
  rail: true,
  airship: true,
  teleportation: true,
  railTunnels: true,
  railMaturity: 0.5,
};

/** The ways of travel whose speed the world knows, slowest surface first. */
export const TRAVEL_MODES = ['sea', 'river', 'trail', 'unpaved-road', 'paved-road', 'rail', 'airship'] as const;

export type TravelMode = (typeof TRAVEL_MODES)[number];

export type TravelSpeedsKmh = Record<TravelMode, number>;

/**
 * Default travel speeds, km/h. The generator plans with these fixed defaults (owner ruling
 * 2026-11-19), so a world does not change when someone edits the speeds shown in the app.
 */
export const DEFAULT_TRAVEL_SPEEDS_KMH: Readonly<TravelSpeedsKmh> = Object.freeze({
  sea: 9,
  river: 6,
  trail: 4,
  'unpaved-road': 5,
  'paved-road': 7,
  rail: 60,
  airship: 90,
});

/** Overrides for generation parameters; a partial `transportTech` keeps the other defaults. */
export type WorldGenerationOverrides = Partial<Omit<WorldGenerationParams, 'transportTech'>> & {
  transportTech?: Partial<TransportTechParams>;
};

export interface WorldGenerationParams {
  targetCellCount: number;
  template: LandmassTemplate;
  aspectPreset?: MapAspectId;
  formatId?: MapFormatId;
  orientation?: MapOrientation;
  rotationQuarterTurns?: 0 | 1 | 2 | 3;
  mapWidthKm?: number;
  climateBand?: ClimateBandId;
  temperatureOffsetC?: number;
  bounds: GeoBounds;
  polityCount: number;
  settlementCount: SettlementCountParam;
  worldTone?: WorldTone;
  transportTech: TransportTechParams;
  seaLevelOffsetMeters: number;
  rainfallMultiplier: number;
}

export type GenerationParams = WorldGenerationParams;
