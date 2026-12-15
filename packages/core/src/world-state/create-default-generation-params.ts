// `WorldMeta`, `MeshGraph`, `WorldCells`, `Waterbody`, `WorldState`, `RailService` and what goes with them.
import { EARTH_RADIUS_METERS, type GeoBounds } from '../geo.js';
import {
  type ArchitecturalSphere,
  type Culture,
  DEFAULT_WORLD_TONE,
  type Language,
  type Municipality,
  type Namebase,
  type Polity,
  type Province,
  type Religion,
  type River,
  type Route,
  type Settlement,
  type Waterfall,
} from '../ontology.js';
import type { RailServiceKind } from '../rail-stations.js';
import type { RuralSite } from '../rural-economy.js';
import type { TectonicBoundary, TectonicPlate, Volcano } from '../tectonics.js';
import {
  computeWorldBounds,
  decomposeAspectId,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  type LandmassTemplate,
  type MapAspectId,
  type MapFormatId,
  type MapOrientation,
  resolveAspectId,
  type WorldGenerationOverrides,
  type WorldGenerationParams,
} from './compute-world-bounds.js';
import { getDefaultMapWidthKmForTemplate } from './template-map-width.js';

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
  name?: string;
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
  /** Geomorphic waterfalls and cascades along river knickpoints. */
  waterfalls?: Waterfall[];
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

  const template: LandmassTemplate = overrides.template ?? 'continents';
  const mapWidthKm = overrides.mapWidthKm ?? getDefaultMapWidthKmForTemplate(template);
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
    template,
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
