import type { RailServiceKind } from './rail-stations.js';
import {
  degToRad,
  EARTH_RADIUS_METERS,
  lonLatToMercatorNormalized,
  mercatorNormalizedToLonLat,
  type GeoBounds,
} from './geo.js';
import {
  DEFAULT_WORLD_TONE,
  type ArchitecturalSphere,
  type Culture,
  type Language,
  type Municipality,
  type Namebase,
  type Polity,
  type Province,
  type Religion,
  type River,
  type Route,
  type Settlement,
  type WorldTone,
} from './ontology.js';
import type { TectonicBoundary, TectonicPlate, Volcano } from './tectonics.js';
import type { RuralSite } from './rural-economy.js';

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

export interface WorldMeta {
  worldSeed: number;
  generatorVersion: string;
  planetRadiusMeters: number;
  bounds: GeoBounds;
  params: WorldGenerationParams;
}

export interface MeshGraph {
  cellCount: number;
  vertexCount: number;
  cellLon: Float32Array;
  cellLat: Float32Array;
  vertexLon: Float32Array;
  vertexLat: Float32Array;
  cellVertexOffsets: Uint32Array;
  cellVertexIds: Uint32Array;
  cellNeighborOffsets: Uint32Array;
  cellNeighborIds: Uint32Array;
  cellBoundaryFlags: Uint8Array;
  canonicalCellU?: Float32Array;
  canonicalCellV?: Float32Array;
}

export interface WorldCells {
  elevationMeters: Float32Array;
  waterbodyId: Int32Array;
  tempMeanC: Float32Array;
  tempSeasonalityC: Float32Array;
  precipMm: Float32Array;
  runoffFlux: Float32Array;
  biomeId: Uint8Array;
  polityId: Uint16Array;
  provinceId: Uint16Array;
  municipalityId: Uint16Array;
  cultureId: Uint16Array;
  /** CSR offsets (length `cellCount + 1`) into `cultureShareIds` / `cultureShareWeights`. */
  cultureShareOffsets: Uint32Array;
  /** Unbounded per-cell living culture IDs, ordered descending by share within each cell's CSR range. */
  cultureShareIds: Uint16Array;
  /** Quantized shares (`0..255`) corresponding to `cultureShareIds`. */
  cultureShareWeights: Uint8Array;
  /** Precursor or conquered former culture ID on this cell (`0` = none). */
  substrateCultureId: Uint16Array;
  /** Ward-Perkins architectural/urban survival strength (`0..255`, `0` = outside substrate footprint). */
  substrateStrength: Uint8Array;
  religionId: Uint16Array;
  /** CSR offsets (length `cellCount + 1`) into `religionShareIds` / `religionShareWeights`. */
  religionShareOffsets: Uint32Array;
  /** Unbounded per-cell religion IDs, ordered descending by share within each cell's CSR range. */
  religionShareIds: Uint16Array;
  /** Quantized shares (`0..255`) corresponding to `religionShareIds`. */
  religionShareWeights: Uint8Array;
  /** Tectonic plate ID (`0` on non-tectonic templates, `1..N` on tectonic templates). */
  plateId: Uint8Array;
  /** Crust classification (`0` = oceanic, `1` = continental shelf/margin, `2` = continental). */
  crustType: Uint8Array;
  /** Quantized seismic hazard intensity (`0..255`, `0` on non-tectonic templates). */
  seismicHazard: Uint8Array;
  languageId: Uint16Array;
  /** CSR offsets (length `cellCount + 1`) into `languageShareIds` / `languageShareWeights`. */
  languageShareOffsets: Uint32Array;
  /** Unbounded per-cell spoken language IDs, ordered descending by share within each cell's CSR range. */
  languageShareIds: Uint16Array;
  /** Quantized shares (`0..255`) corresponding to `languageShareIds`. */
  languageShareWeights: Uint8Array;
  /** Macro rural land-use code per cell (`0` = none/wilderness, `1..8` = `RURAL_LAND_USE_CODE`). */
  ruralLandUse?: Uint8Array;
  pinnedMask: Uint16Array;
}

export interface Waterbody {
  id: number;
  kind: 'ocean' | 'freshwater-lake' | 'saltwater-lake';
  surfaceElevationMeters: number;
  polygonRings: Array<Array<[number, number]>>;
}

export interface WorldState {
  meta: WorldMeta;
  mesh: MeshGraph;
  cells: WorldCells;
  waterbodies: Waterbody[];
  landmassPolygons: Array<Array<[number, number]>>;
  rivers: River[];
  architecturalSpheres?: ArchitecturalSphere[];
  tectonicPlates: TectonicPlate[];
  tectonicBoundaries: TectonicBoundary[];
  volcanoes: Volcano[];
  cultures: Culture[];
  languages: Language[];
  religions: Religion[];
  namebases: Namebase[];
  polities: Polity[];
  provinces: Province[];
  municipalities: Municipality[];
  settlements: Settlement[];
  routes: Route[];
  /** Countryside agricultural, extractive, and rural craft/processing sites. */
  ruralSites?: RuralSite[];
  /** First-class terrain-routed spur roads linking countryside `ruralSites` to the road network. */
  ruralRoutes?: Route[];
  /** Train services over the rail routes, when rail is on (owner request 2026-11-19). */
  railServices?: RailService[];
}

/**
 * A train service: its trains call at `stationIds` in order, running over the rail routes
 * `routeIds` (one per stretch between consecutive stations). Several services may share a route.
 */
export interface RailService {
  id: number;
  stationIds: number[];
  routeIds: number[];
  /** Passengers or goods; both run over the same track (rail-stations.ts). */
  kind: RailServiceKind;
  /** Trains a day in each direction, the same both ways (Victorian all-day service, no rush hour). */
  trainsPerDay: number;
  /**
   * How its trains stop (rail-service-patterns.ts). 'stopping' (the default when absent): an
   * all-stations service, calling at every station on its routes, `routeIds[k]` joining
   * `stationIds[k]` and `stationIds[k + 1]`. 'express': a limited-stop passenger service, calling
   * only at `stationIds` (in order) while running over every stretch in `routeIds`; the stations
   * on those stretches that are not in `stationIds` it passes without stopping (StationCall
   * `stops: false`; core `stationsAlongService` lists them).
   */
  pattern?: RailServicePattern;
  /**
   * Shorter services folded into this one (rule 1 of rail-service-patterns.ts): each ran over a run
   * of this service's stations (or that run and one station beyond its end), and is shown as trains
   * of this line, not as a line of its own. `trainsPerDay` is the trains a day it adds over its own
   * stretches beyond this service's `trainsPerDay` (0 where this service's trains carry its riders).
   */
  shortWorkings?: RailShortWorking[];
  /**
   * Through carriages onto this branch (rule 3 of rail-service-patterns.ts): main-line service
   * `serviceId`'s trains carry carriages for this branch, detached (slipped) at `junctionId` and
   * worked on along this service; `trainsPerDay` of that service's trains a day carry one.
   */
  throughPortions?: RailThroughPortion[];
}

/** A train service's stopping pattern (see `RailService.pattern`). */
export type RailServicePattern = 'stopping' | 'express';

/** A short working folded into its parent line (see `RailService.shortWorkings`). */
export interface RailShortWorking {
  /** Every station it calls at, in order (all stations along its routes). */
  stationIds: number[];
  /** Its stretches, `routeIds[k]` joining `stationIds[k]` and `stationIds[k + 1]`. */
  routeIds: number[];
  /** Trains a day each way it adds over its stretches, beyond the parent's. */
  trainsPerDay: number;
}

/** Through carriages from a main-line service onto a branch (see `RailService.throughPortions`). */
export interface RailThroughPortion {
  /** The main-line service (express or all-stations) whose trains carry the carriages. */
  serviceId: number;
  /** The junction station where the carriages leave the main-line train for the branch. */
  junctionId: number;
  /** Trains a day each way, of the main-line service's, carrying a through carriage for the branch. */
  trainsPerDay: number;
}

export const GENERATOR_VERSION = '0.1.0';

export function createDefaultGenerationParams(
  overrides: WorldGenerationOverrides = {},
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): WorldGenerationParams {
  let formatId: MapFormatId = overrides.formatId ?? '16:9';
  let orientation: MapOrientation = overrides.orientation ?? 'landscape';
  let aspectPreset: MapAspectId;

  if (overrides.aspectPreset && !overrides.formatId && !overrides.orientation) {
    aspectPreset = overrides.aspectPreset;
    const decomposed = decomposeAspectId(aspectPreset);
    formatId = decomposed.format;
    orientation = decomposed.orientation;
  } else if (overrides.formatId || overrides.orientation) {
    aspectPreset = overrides.aspectPreset ?? resolveAspectId(formatId, orientation);
  } else {
    aspectPreset = overrides.aspectPreset ?? '16:9';
  }

  let rotationQuarterTurns: 0 | 1 | 2 | 3;
  if (overrides.rotationQuarterTurns !== undefined) {
    rotationQuarterTurns = (((overrides.rotationQuarterTurns % 4) + 4) % 4) as 0 | 1 | 2 | 3;
    orientation = rotationQuarterTurns % 2 === 1 ? 'portrait' : 'landscape';
    aspectPreset = resolveAspectId(formatId, orientation);
  } else {
    rotationQuarterTurns = orientation === 'portrait' ? 1 : 0;
  }

  const mapWidthKm = overrides.mapWidthKm ?? DEFAULT_MAP_WIDTH_KM;
  const climateBand = overrides.climateBand ?? 'temperate';
  const temperatureOffsetC = overrides.temperatureOffsetC ?? 0;

  const computedBounds =
    overrides.bounds !== undefined
      ? { ...overrides.bounds }
      : computeWorldBounds({
          aspect: aspectPreset,
          mapWidthKm,
          climateBand,
          planetRadiusMeters,
        });

  return {
    targetCellCount: DEFAULT_TARGET_CELL_COUNT,
    template: 'continents',
    polityCount: 8,
    settlementCount: 'auto',
    seaLevelOffsetMeters: 0,
    rainfallMultiplier: 1.0,
    ...overrides,
    worldTone: overrides.worldTone ?? DEFAULT_WORLD_TONE,
    transportTech: {
      ...DEFAULT_TRANSPORT_TECH,
      ...overrides.transportTech,
    },
    aspectPreset,
    formatId,
    orientation,
    rotationQuarterTurns,
    mapWidthKm,
    climateBand,
    temperatureOffsetC,
    bounds: computedBounds,
  };
}

export function createWorldMeta(
  worldSeed: number,
  overrides: WorldGenerationOverrides = {},
  planetRadiusMeters: number = EARTH_RADIUS_METERS,
): WorldMeta {
  const params = createDefaultGenerationParams(overrides, planetRadiusMeters);
  return {
    worldSeed: worldSeed >>> 0,
    generatorVersion: GENERATOR_VERSION,
    planetRadiusMeters,
    bounds: { ...params.bounds },
    params,
  };
}

export function createEmptyWorldCells(cellCount: number): WorldCells {
  const waterbodyId = new Int32Array(cellCount);
  waterbodyId.fill(-1);
  return {
    elevationMeters: new Float32Array(cellCount),
    waterbodyId,
    tempMeanC: new Float32Array(cellCount),
    tempSeasonalityC: new Float32Array(cellCount),
    precipMm: new Float32Array(cellCount),
    runoffFlux: new Float32Array(cellCount),
    biomeId: new Uint8Array(cellCount),
    polityId: new Uint16Array(cellCount),
    provinceId: new Uint16Array(cellCount),
    municipalityId: new Uint16Array(cellCount),
    cultureId: new Uint16Array(cellCount),
    cultureShareOffsets: new Uint32Array(cellCount + 1),
    cultureShareIds: new Uint16Array(0),
    cultureShareWeights: new Uint8Array(0),
    substrateCultureId: new Uint16Array(cellCount),
    substrateStrength: new Uint8Array(cellCount),
    religionId: new Uint16Array(cellCount),
    religionShareOffsets: new Uint32Array(cellCount + 1),
    religionShareIds: new Uint16Array(0),
    religionShareWeights: new Uint8Array(0),
    plateId: new Uint8Array(cellCount),
    crustType: new Uint8Array(cellCount),
    seismicHazard: new Uint8Array(cellCount),
    languageId: new Uint16Array(cellCount),
    languageShareOffsets: new Uint32Array(cellCount + 1),
    languageShareIds: new Uint16Array(0),
    languageShareWeights: new Uint8Array(0),
    ruralLandUse: new Uint8Array(cellCount),
    pinnedMask: new Uint16Array(cellCount),
  };
}

export function createEmptyWorldState(meta: WorldMeta, mesh: MeshGraph): WorldState {
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    architecturalSpheres: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    ruralSites: [],
    ruralRoutes: [],
  };
}

export function validateSettlementInvariants(
  settlement: Settlement,
  options: {
    requireReligionShares?: boolean;
    requireLanguageShares?: boolean;
    requireCultureShares?: boolean;
  } = {},
): string[] {
  const errors: string[] = [];
  if (settlement.population <= 0) {
    errors.push(`Settlement ${settlement.id} has non-positive population`);
  }
  if (settlement.boundaryPolygon.length < 4) {
    errors.push(`Settlement ${settlement.id} boundaryPolygon requires >= 4 points (closed ring)`);
  }
  const shares = Object.values(settlement.economy.wealthShares);
  const sum = shares.reduce((acc, v) => acc + v, 0);
  if (!(Math.abs(sum - 1.0) <= 1e-3)) {
    errors.push(`Settlement ${settlement.id} wealthShares sum to ${sum}, expected 1.0`);
  }

  const relEntries = Object.entries(settlement.religionShares);
  if (options.requireReligionShares && relEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty religionShares`);
  } else if (relEntries.length > 0) {
    let relSum = 0;
    for (const [rid, val] of relEntries) {
      if (!(Number.isFinite(val) && val >= 0)) {
        errors.push(`Settlement ${settlement.id} has invalid religion share for religion ${rid}: ${val}`);
      }
      relSum += val;
    }
    if (!(Math.abs(relSum - 1.0) <= 1e-3)) {
      errors.push(`Settlement ${settlement.id} religionShares sum to ${relSum}, expected 1.0`);
    }
  }

  const langEntries = Object.entries(settlement.languageShares ?? {});
  if (options.requireLanguageShares && langEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty languageShares`);
  } else if (langEntries.length > 0) {
    let langSum = 0;
    for (const [lid, val] of langEntries) {
      if (!(Number.isFinite(val) && val >= 0)) {
        errors.push(`Settlement ${settlement.id} has invalid language share for language ${lid}: ${val}`);
      }
      langSum += val;
    }
    if (!(Math.abs(langSum - 1.0) <= 1e-3)) {
      errors.push(`Settlement ${settlement.id} languageShares sum to ${langSum}, expected 1.0`);
    }
  }

  const cultEntries = Object.entries(settlement.cultureShares ?? {});
  if (options.requireCultureShares && cultEntries.length === 0) {
    errors.push(`Settlement ${settlement.id} has empty cultureShares`);
  } else if (cultEntries.length > 0) {
    let cultSum = 0;
    for (const [cid, val] of cultEntries) {
      if (!(Number.isFinite(val) && val >= 0 && val <= 1)) {
        errors.push(`Settlement ${settlement.id} has invalid culture share for culture ${cid}: ${val}`);
      }
      cultSum += val;
    }
    if (!(Math.abs(cultSum - 1.0) <= 2e-3)) {
      errors.push(`Settlement ${settlement.id} cultureShares sum to ${cultSum}, expected 1.0`);
    }
  }

  if (settlement.architecture) {
    const { primaryStyle, substrateStyle, layeringMode } = settlement.architecture;
    if (layeringMode === 'native') {
      if (substrateStyle !== undefined) {
        errors.push(
          `Settlement ${settlement.id} has native architecture with unexpected substrateStyle ${substrateStyle}`,
        );
      }
    } else if (substrateStyle === undefined || substrateStyle === primaryStyle) {
      errors.push(
        `Settlement ${settlement.id} has ${layeringMode} architecture requiring substrateStyle !== ${primaryStyle}`,
      );
    }
  }

  const { tradeThroughput, production, demand, surplusDeficit } = settlement.economy;
  if (!(Number.isFinite(tradeThroughput) && tradeThroughput >= 0)) {
    errors.push(`Settlement ${settlement.id} has invalid tradeThroughput: ${tradeThroughput}`);
  }
  for (const [good, val] of Object.entries(production)) {
    if (val !== undefined && !(Number.isFinite(val) && val >= 0)) {
      errors.push(`Settlement ${settlement.id} has invalid production for ${good}: ${val}`);
    }
  }
  for (const [good, val] of Object.entries(demand)) {
    if (val !== undefined && !(Number.isFinite(val) && val >= 0)) {
      errors.push(`Settlement ${settlement.id} has invalid demand for ${good}: ${val}`);
    }
  }
  for (const [good, bal] of Object.entries(surplusDeficit)) {
    if (bal === undefined) continue;
    if (!Number.isFinite(bal)) {
      errors.push(`Settlement ${settlement.id} has invalid surplusDeficit for ${good}: ${bal}`);
      continue;
    }
    const prod = (production as Record<string, number | undefined>)[good];
    const dem = (demand as Record<string, number | undefined>)[good];
    if (prod !== undefined && dem !== undefined) {
      const expected = prod - dem;
      if (Math.abs(bal - expected) > 1e-3) {
        errors.push(
          `Settlement ${settlement.id} surplusDeficit for ${good} is ${bal}, expected ${expected}`,
        );
      }
    }
  }

  const instIds = new Set(settlement.institutions.map((i) => i.id));
  const wardIds = new Set(settlement.wards.map((w) => w.id));
  for (const inst of settlement.institutions) {
    if (inst.anchoredWardId && !wardIds.has(inst.anchoredWardId)) {
      errors.push(`Institution ${inst.id} references unknown ward ${inst.anchoredWardId}`);
    }
  }
  for (const ward of settlement.wards) {
    for (const id of ward.institutionIds) {
      if (!instIds.has(id)) {
        errors.push(`Ward ${ward.id} references unknown institution ${id}`);
      }
    }
  }
  return errors;
}
