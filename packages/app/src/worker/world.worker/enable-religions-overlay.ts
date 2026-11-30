import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedReligionsSource,
  clearReligionPatchTimer,
  currentState,
  minActiveEpoch,
  pendingReligionPatchTimer,
  poolSlots,
  religionsOverlayActive,
  religionsOverlayEnabledGen,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildReligionGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableReligionsOverlay */
export function handleRequestEnableReligionsOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableReligionsOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  religionsOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (religionsOverlayEnabledGen.now !== gen || !cachedReligionsSource.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedReligionsSource.now = buildReligionGeoJsonSource(currentState.now, topo);
    tilePipeline.now.setReligionsSource(cachedReligionsSource.now);
    religionsOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setRel: TileWorkerRequest = {
          type: 'setReligionsSource',
          worldGen: gen,
          source: cachedReligionsSource.now,
        };
        slot.worker.postMessage(setRel);
      }
    }
  }
  clearReligionPatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { buffer, transferables } = tilePipeline.now.compileReligionsTile(coord);
      const patch: WorkerResponse = {
        type: 'tilePolygonPatch',
        epoch: msg.epoch,
        coord,
        source: 'religions',
        buffer,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingReligionPatchTimer.now = setTimeout(() => {
        pendingReligionPatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
