import type {
  ClimateBandId,
  Culture,
  GeoBounds,
  InstitutionKind,
  InstitutionScale,
  Polity,
  Settlement,
  TileCoord,
  WardLandUse,
  WorldGenerationParams,
  WorldMeta,
} from '@fantasy-maps/core';
import type { GenerationStage } from '@fantasy-maps/generator';
import type { CompiledTilePayload, HitTestResult, SdfGlyphAtlas } from '@fantasy-maps/tiles';

export type LoadStage =
  | GenerationStage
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
  | { type: 'requestTile'; requestId: number; epoch: number; coord: TileCoord }
  | { type: 'cancelBelowZoom'; minEpoch: number }
  | { type: 'hitTest'; requestId: number; lon: number; lat: number; zoom: number }
  | { type: 'requestCityA11y'; requestId: number; epoch: number; settlementId: number };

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
  polityGeo: Record<number, PolityGeoSummary>;
  cultures: Culture[];
  settlements: Settlement[];
  riverCount: number;
  routeCount: number;
  glyphAtlas: SdfGlyphAtlas;
}

export type WorkerResponse =
  | { type: 'generated'; requestId: number; summary: WorldSummary; mode?: WorkerGenerationMode }
  /** A `deferBuild` step was applied; its world is not built for display. */
  | { type: 'replayed'; requestId: number; mode: WorkerGenerationMode }
  | { type: 'tile'; requestId: number; epoch: number; payload: CompiledTilePayload }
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
