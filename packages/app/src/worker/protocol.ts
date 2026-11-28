import type {
  ArchitecturalSphere,
  ClimateBandId,
  Culture,
  GeoBounds,
  InstitutionKind,
  InstitutionScale,
  Language,
  Municipality,
  Polity,
  Province,
  Religion,
  Settlement,
  TileCoord,
  Volcano,
  WardLandUse,
  WorldGenerationParams,
  WorldMeta,
} from '@fantasy-maps/core';
import type { GenerationStage } from '@fantasy-maps/generator';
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

export type WorkerGenerationMode = 'generate' | 'rescale' | 'recomputeClimate' | 'rotate';

/**
 * Set on restore-replay steps whose world is not shown: the worker applies the step
 * but skips building tiles and the spatial index, and replies `replayed`.
 */
interface DeferBuild {
  deferBuild?: true;
  /**
   * The recipe of the world this request ends with (`recipeCacheKey`): once that world is finished
   * the worker keeps it under this key, for `restore`. Unset: the world is not kept.
   */
  cacheKey?: string;
}

export type WorkerRequest =
  | ({
      type: 'generate';
      requestId: number;
      worldSeed: number;
      params: Partial<WorldGenerationParams>;
    } & DeferBuild)
  | ({ type: 'rescale'; requestId: number; mapWidthKm: number } & DeferBuild)
  | ({
      type: 'recomputeClimate';
      requestId: number;
      climateBand: ClimateBandId;
      temperatureOffsetC: number;
    } & DeferBuild)
  | ({ type: 'rotate'; requestId: number; quarterTurnsCw?: 1 | 2 | 3 } & DeferBuild)
  /** Open the finished world kept under `cacheKey`: replies `generated`, or `cacheMiss` when it is not kept. */
  | { type: 'restore'; requestId: number; cacheKey: string }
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
  | { type: 'enableSeismicOverlay'; epoch: number; coords: TileCoord[] };

export interface PolityGeoSummary {
  anchorLon: number;
  anchorLat: number;
  bounds: GeoBounds;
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
  cultures: Culture[];
  architecturalSpheres: ArchitecturalSphere[];
  religions: Religion[];
  languages: Language[];
  /** Lookup of namebase id -> human-readable sound preset label (e.g. "Germanic"). */
  namebaseNames: Record<string, string>;
  hasTectonics: boolean;
  volcanoes: Volcano[];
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
  /** A `deferBuild` step was applied; its world is not built for display. */
  | { type: 'replayed'; requestId: number; mode: WorkerGenerationMode }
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
      source: 'religions' | 'languages' | 'cultures' | 'seismic-zones';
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
      source: 'fault-lines';
      buffer: LineGpuBuffers;
    }
  | {
      type: 'tileSymbolPatch';
      epoch: number;
      coord: TileCoord;
      source: 'volcanoes';
      buffer: SymbolGpuBuffers;
    }
  | { type: 'hitResult'; requestId: number; result: HitTestResult }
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
