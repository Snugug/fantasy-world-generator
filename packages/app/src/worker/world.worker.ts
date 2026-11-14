import type { WorldState } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import { SpatialQueryEngine, TilePipeline } from '@fantasy-maps/tiles';
import type { WorkerRequest, WorkerResponse } from './protocol.js';

let currentState: WorldState | null = null;
let tilePipeline: TilePipeline | null = null;
let spatialIndex: SpatialQueryEngine | null = null;
let minActiveEpoch = 0;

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

      const response: WorkerResponse = {
        type: 'generated',
        requestId: msg.requestId,
        summary: {
          meta: currentState.meta,
          polities: currentState.polities,
          settlements: currentState.settlements,
          riverCount: currentState.rivers.length,
          routeCount: currentState.routes.length,
          glyphAtlas: tilePipeline.glyphAtlas,
        },
      };
      self.postMessage(response);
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
