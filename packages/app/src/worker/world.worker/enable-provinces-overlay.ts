import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearProvincePatchTimer, getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedProvincesSources,
  currentState,
  minActiveEpoch,
  pendingProvincePatchTimer,
  poolSlots,
  provincesOverlayActive,
  provincesOverlayEnabledGen,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildProvinceOverlaySources } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableProvincesOverlay */
export function handleRequestEnableProvincesOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableProvincesOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  provincesOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (provincesOverlayEnabledGen.now !== gen || !cachedProvincesSources.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedProvincesSources.now = buildProvinceOverlaySources(currentState.now, topo);
    tilePipeline.now.setProvincesSources(cachedProvincesSources.now);
    provincesOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setProv: TileWorkerRequest = {
          type: 'setProvincesSources',
          worldGen: gen,
          sources: cachedProvincesSources.now,
        };
        slot.worker.postMessage(setProv);
      }
    }
  }
  clearProvincePatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { polygons, lines, symbols, transferables } = tilePipeline.now.compileProvincesTile(coord);
      const patch: WorkerResponse = {
        type: 'tileLayerPatch',
        epoch: msg.epoch,
        coord,
        polygons,
        lines,
        symbols,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingProvincePatchTimer.now = setTimeout(() => {
        pendingProvincePatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
