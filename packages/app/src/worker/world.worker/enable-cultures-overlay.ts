import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedCulturesSource,
  clearCulturePatchTimer,
  culturesOverlayActive,
  culturesOverlayEnabledGen,
  currentState,
  minActiveEpoch,
  pendingCulturePatchTimer,
  poolSlots,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildCultureGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableCulturesOverlay */
export function handleRequestEnableCulturesOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableCulturesOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  culturesOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (culturesOverlayEnabledGen.now !== gen || !cachedCulturesSource.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedCulturesSource.now = buildCultureGeoJsonSource(currentState.now, topo);
    tilePipeline.now.setCulturesSource(cachedCulturesSource.now);
    culturesOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setCult: TileWorkerRequest = {
          type: 'setCulturesSource',
          worldGen: gen,
          source: cachedCulturesSource.now,
        };
        slot.worker.postMessage(setCult);
      }
    }
  }
  clearCulturePatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { buffer, transferables } = tilePipeline.now.compileCulturesTile(coord);
      const patch: WorkerResponse = {
        type: 'tilePolygonPatch',
        epoch: msg.epoch,
        coord,
        source: 'cultures',
        buffer,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingCulturePatchTimer.now = setTimeout(() => {
        pendingCulturePatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
