import type { WorldState } from '@fantasy-maps/core';
import {
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
} from '@fantasy-maps/generator';
import {
  invalidateWorldTerrainCache,
  SpatialQueryEngine,
  TilePipeline,
} from '@fantasy-maps/tiles';
import type { WorkerGenerationMode, WorkerRequest, WorkerResponse } from './protocol.js';

let currentState: WorldState | null = null;
let tilePipeline: TilePipeline | null = null;
let spatialIndex: SpatialQueryEngine | null = null;
let minActiveEpoch = 0;

function postGenerated(
  requestId: number,
  mode: WorkerGenerationMode,
  state: WorldState,
  pipeline: TilePipeline,
): void {
  const response: WorkerResponse = {
    type: 'generated',
    requestId,
    mode,
    summary: {
      meta: state.meta,
      polities: state.polities,
      settlements: state.settlements,
      riverCount: state.rivers.length,
      routeCount: state.routes.length,
      glyphAtlas: pipeline.glyphAtlas,
    },
  };
  self.postMessage(response);
}

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'cancelBelowZoom') {
      minActiveEpoch = Math.max(minActiveEpoch, msg.minEpoch);
      return;
    }

    if (msg.type === 'generate') {
      currentState = generateWorld({ worldSeed: msg.worldSeed, ...msg.params });
      tilePipeline = new TilePipeline(currentState);
      spatialIndex = new SpatialQueryEngine(currentState);
      postGenerated(msg.requestId, 'generate', currentState, tilePipeline);
      return;
    }

    if (msg.type === 'rescale' || msg.type === 'recomputeClimate' || msg.type === 'rotate') {
      if (!currentState) {
        if (msg.type === 'rescale') {
          currentState = generateWorld({ worldSeed: 2026, mapWidthKm: msg.mapWidthKm });
        } else if (msg.type === 'recomputeClimate') {
          currentState = generateWorld({
            worldSeed: 2026,
            climateBand: msg.climateBand,
            temperatureOffsetC: msg.temperatureOffsetC,
          });
        } else {
          currentState = generateWorld({
            worldSeed: 2026,
            rotationQuarterTurns: msg.quarterTurnsCw ?? 1,
          });
        }
        tilePipeline = new TilePipeline(currentState);
        spatialIndex = new SpatialQueryEngine(currentState);
        postGenerated(msg.requestId, msg.type, currentState, tilePipeline);
        return;
      }

      const reusableAtlas = tilePipeline?.glyphAtlas;
      if (msg.type === 'rescale') {
        rescaleWorldState(currentState, msg.mapWidthKm);
      } else if (msg.type === 'recomputeClimate') {
        recomputeWorldClimate(currentState, {
          climateBand: msg.climateBand,
          temperatureOffsetC: msg.temperatureOffsetC,
        });
      } else {
        rotateWorldState(currentState, msg.quarterTurnsCw ?? 1);
      }
      invalidateWorldTerrainCache(currentState);

      tilePipeline = new TilePipeline(currentState, reusableAtlas);
      spatialIndex = new SpatialQueryEngine(currentState);
      postGenerated(msg.requestId, msg.type, currentState, tilePipeline);
      return;
    }

    if (msg.type === 'requestTile') {
      if (!tilePipeline || msg.epoch < minActiveEpoch) return;
      const { payload, transferables } = tilePipeline.getTile(msg.coord);
      const response: WorkerResponse = {
        type: 'tile',
        requestId: msg.requestId,
        epoch: msg.epoch,
        payload,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(response, transferables);
      return;
    }

    if (msg.type === 'hitTest') {
      if (!spatialIndex) return;
      const result = spatialIndex.queryFeaturesAt(msg.lon, msg.lat, msg.zoom);
      const response: WorkerResponse = {
        type: 'hitResult',
        requestId: msg.requestId,
        result,
      };
      self.postMessage(response);
    }
  } catch (err) {
    const reqId = 'requestId' in msg ? msg.requestId : 0;
    const response: WorkerResponse = {
      type: 'error',
      requestId: reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
