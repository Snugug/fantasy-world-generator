import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearMunicipalityPatchTimer, getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedMunicipalitiesSources,
  currentState,
  minActiveEpoch,
  municipalitiesOverlayActive,
  municipalitiesOverlayEnabledGen,
  pendingMunicipalityPatchTimer,
  poolSlots,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildMunicipalityOverlaySources } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableMunicipalitiesOverlay */
export function handleRequestEnableMunicipalitiesOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableMunicipalitiesOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  municipalitiesOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (municipalitiesOverlayEnabledGen.now !== gen || !cachedMunicipalitiesSources.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedMunicipalitiesSources.now = buildMunicipalityOverlaySources(currentState.now, topo);
    tilePipeline.now.setMunicipalitiesSources(cachedMunicipalitiesSources.now);
    municipalitiesOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setMuni: TileWorkerRequest = {
          type: 'setMunicipalitiesSources',
          worldGen: gen,
          sources: cachedMunicipalitiesSources.now,
        };
        slot.worker.postMessage(setMuni);
      }
    }
  }
  clearMunicipalityPatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { polygons, lines, symbols, transferables } =
        tilePipeline.now.compileMunicipalitiesTile(coord);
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
      pendingMunicipalityPatchTimer.now = setTimeout(() => {
        pendingMunicipalityPatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
