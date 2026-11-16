import type {
  ClimateBandId,
  Polity,
  Settlement,
  TileCoord,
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

export type WorkerRequest =
  | { type: 'generate'; requestId: number; worldSeed: number; params: Partial<WorldGenerationParams> }
  | { type: 'rescale'; requestId: number; mapWidthKm: number }
  | {
      type: 'recomputeClimate';
      requestId: number;
      climateBand: ClimateBandId;
      temperatureOffsetC: number;
    }
  | { type: 'rotate'; requestId: number; quarterTurnsCw?: 1 | 2 | 3 }
  | { type: 'requestTile'; requestId: number; epoch: number; coord: TileCoord }
  | { type: 'cancelBelowZoom'; minEpoch: number }
  | { type: 'hitTest'; requestId: number; lon: number; lat: number; zoom: number };

export interface WorldSummary {
  meta: WorldMeta;
  polities: Polity[];
  settlements: Settlement[];
  riverCount: number;
  routeCount: number;
  glyphAtlas: SdfGlyphAtlas;
}

export type WorkerResponse =
  | { type: 'generated'; requestId: number; summary: WorldSummary; mode?: WorkerGenerationMode }
  | { type: 'tile'; requestId: number; epoch: number; payload: CompiledTilePayload }
  | { type: 'hitResult'; requestId: number; result: HitTestResult }
  | {
      type: 'progress';
      requestId: number;
      stage: LoadStage;
      phase: 'start' | 'end';
      elapsedMs: number;
    }
  | { type: 'error'; requestId: number; message: string };
