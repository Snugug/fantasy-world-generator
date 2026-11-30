import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearVolcanoesPatchTimer } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedVolcanoesSource,
  currentState,
  minActiveEpoch,
  pendingVolcanoesPatchTimer,
  poolSlots,
  tilePipeline,
  volcanoesOverlayActive,
  volcanoesOverlayEnabledGen,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildVolcanoesGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableVolcanoesOverlay */
export function handleRequestEnableVolcanoesOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableVolcanoesOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  volcanoesOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (volcanoesOverlayEnabledGen.now !== gen || !cachedVolcanoesSource.now) {
    cachedVolcanoesSource.now = buildVolcanoesGeoJsonSource(currentState.now);
    tilePipeline.now.setVolcanoesSource(cachedVolcanoesSource.now);
    volcanoesOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setVolc: TileWorkerRequest = {
          type: 'setVolcanoesSource',
          worldGen: gen,
          source: cachedVolcanoesSource.now,
        };
        slot.worker.postMessage(setVolc);
      }
    }
  }
  clearVolcanoesPatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { buffer, transferables } = tilePipeline.now.compileVolcanoesTile(coord);
      const patch: WorkerResponse = {
        type: 'tileSymbolPatch',
        epoch: msg.epoch,
        coord,
        source: 'volcanoes',
        buffer,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingVolcanoesPatchTimer.now = setTimeout(() => {
        pendingVolcanoesPatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
