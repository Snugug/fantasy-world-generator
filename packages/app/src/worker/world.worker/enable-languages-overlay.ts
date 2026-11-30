import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedLanguagesSource,
  clearLanguagePatchTimer,
  currentState,
  languagesOverlayActive,
  languagesOverlayEnabledGen,
  minActiveEpoch,
  pendingLanguagePatchTimer,
  poolSlots,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildLanguageGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableLanguagesOverlay */
export function handleRequestEnableLanguagesOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableLanguagesOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  languagesOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (languagesOverlayEnabledGen.now !== gen || !cachedLanguagesSource.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedLanguagesSource.now = buildLanguageGeoJsonSource(currentState.now, topo);
    tilePipeline.now.setLanguagesSource(cachedLanguagesSource.now);
    languagesOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setLang: TileWorkerRequest = {
          type: 'setLanguagesSource',
          worldGen: gen,
          source: cachedLanguagesSource.now,
        };
        slot.worker.postMessage(setLang);
      }
    }
  }
  clearLanguagePatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { buffer, transferables } = tilePipeline.now.compileLanguagesTile(coord);
      const patch: WorkerResponse = {
        type: 'tilePolygonPatch',
        epoch: msg.epoch,
        coord,
        source: 'languages',
        buffer,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingLanguagePatchTimer.now = setTimeout(() => {
        pendingLanguagePatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
