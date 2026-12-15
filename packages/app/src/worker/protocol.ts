import type {
  ArchitecturalSphere,
  Biome,
  Culture,
  GeoBounds,
  InstitutionKind,
  InstitutionScale,
  Language,
  Municipality,
  Polity,
  Province,
  Religion,
  RuralSite,
  Settlement,
  TileCoord,
  Volcano,
  WardLandUse,
  WorldGenerationParams,
  WorldMeta,
} from '@fantasy-maps/core';
import type { GenerationStage } from '@fantasy-maps/worldgen';
import type {
  CompiledTilePayload,
  HitTestResult,
  LineGpuBuffers,
  PolygonGpuBuffers,
  SdfGlyphAtlas,
  SymbolGpuBuffers,
} from '@fantasy-maps/tiles';

export type LoadStage =
  | GenerationStage
  /** Rail, airships and teleportation, planned after the map is first shown (see `generated.complete`). */
  | 'transport-networks'
  | 'remap'
  | 'climate'
  | 'tile-pipeline'
  | 'spatial-index'
  | 'first-tiles';

/**
 * What a pipeline request is shown as in progress. Every pipeline request carries the whole target
 * settings, so the label never changes which world is built.
 */
export type WorkerGenerationMode = 'generate' | 'rescale' | 'recomputeClimate';

/** The settings a pipeline request builds its world from (with its `worldSeed`). */
export type GenerateParams = Partial<WorldGenerationParams>;

interface KeptUnder {
  /**
   * The recipe of the world this request builds (`recipeCacheKey`): the worker opens the world kept
   * under it if there is one, and keeps the world it builds under it. Unset: the world is not kept.
   */
  cacheKey?: string;
}

export type WorkerRequest =
  /** Build the world of `worldSeed` and `params`; `type` only labels progress. */
  | ({
      type: WorkerGenerationMode;
      requestId: number;
      worldSeed: number;
      params: GenerateParams;
    } & KeptUnder)
  /**
   * Open the finished world kept under `cacheKey`, the world of `worldSeed` and `params`: replies
   * `generated`, or `cacheMiss` when it is not kept.
   */
  | { type: 'restore'; requestId: number; cacheKey: string; worldSeed: number; params: GenerateParams }
  | {
      type: 'requestTile';
      requestId: number;
      epoch: number;
      coord: TileCoord;
      priority?: 'visible' | 'prefetch';
    }
  | { type: 'cancelTiles'; epoch: number; coords: TileCoord[] }
  | { type: 'cancelBelowZoom'; minEpoch: number }
  | { type: 'prewarmSettlement'; epoch: number; settlementId: number }
  | { type: 'invalidateRegion'; bounds: GeoBounds }
  | { type: 'invalidateSettlement'; settlementId: number; bounds?: GeoBounds }
  | { type: 'hitTest'; requestId: number; lon: number; lat: number; zoom: number }
  | { type: 'firstTilesReady' }
  | { type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number }
  /** Lazily builds the Religions GeoJSON overlay (0 ms when unused) and patches cached tiles. */
  | { type: 'enableReligionsOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Languages GeoJSON overlay (0 ms when unused) and patches cached tiles. */
  | { type: 'enableLanguagesOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Cultures GeoJSON overlay (0 ms when unused) and patches cached tiles. */
  | { type: 'enableCulturesOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Provinces GeoJSON overlay bundle (0 ms when unused) and patches cached tiles. */
  | { type: 'enableProvincesOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Municipalities GeoJSON overlay bundle (0 ms when unused) and patches cached tiles. */
  | { type: 'enableMunicipalitiesOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Volcanoes symbol overlay (0 ms when unused) and patches cached tiles. */
  | { type: 'enableVolcanoesOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Seismic Zones + Fault Lines overlays (0 ms when unused) and patches cached tiles. */
  | { type: 'enableSeismicOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the land-cell grid outlines overlay (0 ms when unused) and patches cached tiles. */
  | { type: 'enableCellsOverlay'; epoch: number; coords: TileCoord[] }
  /** Lazily builds the Rural Land Use + Countryside Sites overlays (0 ms when unused) and patches cached tiles. */
  | { type: 'enableLandUseOverlay'; epoch: number; coords: TileCoord[] };

export interface PolityGeoSummary {
  anchorLon: number;
  anchorLat: number;
  bounds: GeoBounds;
}

export type NaturalLandmarkKind = 'lake' | 'peak' | 'forest';

export interface NaturalLandmarkSummary {
  id: string;
  kind: NaturalLandmarkKind;
  name: string;
  lon: number;
  lat: number;
  cellId: number;
  elevationMeters?: number;
  waterbodyId?: number;
  waterbodyKind?: 'freshwater-lake' | 'saltwater-lake';
  sacredReligionId?: number;
  /** All religions that specifically venerate this landmark as a sacred natural site. */
  sacredReligionIds?: number[];
  polityId: number;
  /** All positive polity IDs meaningfully overlapping this area landmark (ordered by cell share descending). */
  polityIds?: number[];
  provinceId: number;
  municipalityId: number;
  prominence: number;
  /** Approximate surface area in square kilometers for area features (lakes, forests). */
  areaKm2?: number;
  /** Flattened closed boundary rings `[lon0, lat0, ...]` for area features (lakes, forests). */
  outlines?: number[][];
  /** Geographic bounding box enclosing all rings of this area feature. */
  bounds?: GeoBounds;
}

export interface TerritoryGeographySummary {
  anchorLon: number;
  anchorLat: number;
  bounds: GeoBounds;
  biomes: Array<{ biome: Biome; share: number }>;
  minElevM: number;
  maxElevM: number;
  minTempC: number;
  maxTempC: number;
  meanPrecipMm: number;
  peakSeismicHazard: number;
  /** Cell-level fallback shares when a territory has zero settlements. */
  cellReligions: Array<{ id: number; share: number }>;
  cellLanguages: Array<{ id: number; share: number }>;
  cellCultures: Array<{ id: number; share: number }>;
  /** Volcano IDs located within this territory's land cells. */
  volcanoIds?: number[];
  /** Natural landmark IDs (lakes, peaks, forests) located within this territory. */
  naturalLandmarkIds?: string[];
}

export interface CityA11yWard {
  id: string;
  name: string;
  landUse: WardLandUse;
  lon: number;
  lat: number;
  /** The ward's boundary as drawn on the map: lon, lat pairs round the ring. */
  outline: number[];
}

export interface CityA11yLandmark {
  institutionId: string;
  localizedLabel: string;
  kind: InstitutionKind;
  scale: InstitutionScale;
  lon: number;
  lat: number;
}

export interface WorldSummary {
  meta: WorldMeta;
  polities: Polity[];
  provinces: Province[];
  municipalities: Municipality[];
  polityGeo: Record<number, PolityGeoSummary>;
  territoryGeography?: Record<string, TerritoryGeographySummary>;
  cultures: Culture[];
  architecturalSpheres: ArchitecturalSphere[];
  religions: Religion[];
  languages: Language[];
  /** Lookup of namebase id -> human-readable sound preset label (e.g. "Germanic"). */
  namebaseNames: Record<string, string>;
  hasTectonics: boolean;
  volcanoes: Volcano[];
  volcanoSacredReligionIds?: Record<number, number[]>;
  naturalLandmarks?: NaturalLandmarkSummary[];
  lakeNames?: Record<number, string>;
  lakeOutlines?: Record<number, number[][]>;
  ruralSites: RuralSite[];
  settlements: Settlement[];
  riverCount: number;
  routeCount: number;
  glyphAtlas: SdfGlyphAtlas;
}

export type WorkerResponse =
  /**
   * A world is built for display. `complete: false`: it is shown before its rail, airships and
   * teleportation are planned, and a second `generated` for the same request follows with the
   * finished world (`complete: true`).
   */
  | { type: 'generated'; requestId: number; summary: WorldSummary; mode?: WorkerGenerationMode; complete: boolean }
  /** No world is kept under a `restore` request's key: it must be built. */
  | { type: 'cacheMiss'; requestId: number }
  /** The world asked for was kept from before and is being opened, not made. */
  | { type: 'madeBefore'; requestId: number }
  | {
      type: 'tile';
      requestId: number;
      epoch: number;
      payload: CompiledTilePayload;
      priority?: 'visible' | 'prefetch';
      fromCache?: boolean;
    }
  | {
      type: 'tilePolygonPatch';
      epoch: number;
      coord: TileCoord;
      source: 'religions' | 'languages' | 'cultures' | 'seismic-zones' | 'land-use';
      buffer: PolygonGpuBuffers;
    }
  | {
      type: 'tileLayerPatch';
      epoch: number;
      coord: TileCoord;
      polygons?: Record<string, PolygonGpuBuffers>;
      lines?: Record<string, LineGpuBuffers>;
      symbols?: Record<string, SymbolGpuBuffers>;
    }
  | {
      type: 'tileLinePatch';
      epoch: number;
      coord: TileCoord;
      source: 'fault-lines' | 'cells';
      buffer: LineGpuBuffers;
    }
  | {
      type: 'tileSymbolPatch';
      epoch: number;
      coord: TileCoord;
      source: 'volcanoes' | 'rural-sites';
      buffer: SymbolGpuBuffers;
    }
  | { type: 'hitResult'; requestId: number; result: HitTestResult | null }
  | {
      type: 'cityA11y';
      requestId: number;
      epoch: number;
      settlementId: number;
      wards: CityA11yWard[];
      landmarks: CityA11yLandmark[];
    }
  | {
      type: 'progress';
      requestId: number;
      stage: LoadStage;
      phase: 'start' | 'end';
      elapsedMs: number;
    }
  | { type: 'error'; requestId: number; message: string };
