import type { Polity, Settlement, TileCoord, WorldGenerationParams, WorldMeta } from '@fantasy-maps/core';
import type { CompiledTilePayload, HitTestResult, SdfGlyphAtlas } from '@fantasy-maps/tiles';

export type WorkerRequest =
  | { type: 'generate'; requestId: number; worldSeed: number; params: Partial<WorldGenerationParams> }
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
  | { type: 'generated'; requestId: number; summary: WorldSummary }
  | { type: 'tile'; requestId: number; epoch: number; payload: CompiledTilePayload }
  | { type: 'hitResult'; requestId: number; result: HitTestResult }
  | { type: 'error'; requestId: number; message: string };
