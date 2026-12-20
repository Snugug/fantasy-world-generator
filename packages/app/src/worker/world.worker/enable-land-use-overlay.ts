import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearLandUsePatchTimer, getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedLandUseSource,
  cachedRuralSitesSource,
  currentState,
  landUseOverlayActive,
  landUseOverlayEnabledGen,
  minActiveEpoch,
  pendingLandUsePatchTimer,
  poolSlots,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildLandUseGeoJsonSource, buildRuralSitesGeoJsonSource } from '@fantasy-maps/tiles';

const BATCH_SIZE = 16;

function ensureLandUseOverlaySources(gen: number): void {
  if (!tilePipeline.now || !currentState.now) return;
  if (landUseOverlayEnabledGen.now === gen && cachedLandUseSource.now) return;
  const topo = getOrBuildVoronoiTopology(currentState.now, gen);
  cachedLandUseSource.now = buildLandUseGeoJsonSource(currentState.now, topo);
  cachedRuralSitesSource.now = buildRuralSitesGeoJsonSource(currentState.now);
  tilePipeline.now.setLandUseSources(cachedLandUseSource.now, cachedRuralSitesSource.now);
  landUseOverlayEnabledGen.now = gen;
  for (const slot of poolSlots.now) {
    if (slot.ready && slot.worldGen === gen) {
      const setLu: TileWorkerRequest = {
        type: 'setLandUseSources',
        worldGen: gen,
        landUse: cachedLandUseSource.now,
        ruralSites: cachedRuralSitesSource.now,
      };
      slot.worker.postMessage(setLu);
    }
  }
}

function emitLandUsePatchBatch(
  gen: number,
  epoch: number,
  coords: readonly TileCoord[],
  startIdx: number,
): void {
  if (gen !== worldGeneration.now || !tilePipeline.now || epoch < minActiveEpoch.now) return;
  const end = Math.min(coords.length, startIdx + BATCH_SIZE);
  const scope = self as unknown as DedicatedWorkerGlobalScope;
  for (let i = startIdx; i < end; i++) {
    const coord = coords[i]!;
    const { landUse, ruralSites } = tilePipeline.now.compileLandUseTile(coord);
    const luTransfer: ArrayBuffer[] = [];
    if (landUse.vertices.byteLength > 0) luTransfer.push(landUse.vertices.buffer as ArrayBuffer);
    if (landUse.indices.byteLength > 0) luTransfer.push(landUse.indices.buffer as ArrayBuffer);
    const luPatch: WorkerResponse = {
      type: 'tilePolygonPatch',
      epoch,
      coord,
      source: 'land-use',
      buffer: landUse,
    };
    scope.postMessage(luPatch, luTransfer);

    const rsTransfer: ArrayBuffer[] = [];
    if (ruralSites.vertices.byteLength > 0) rsTransfer.push(ruralSites.vertices.buffer as ArrayBuffer);
    if (ruralSites.indices.byteLength > 0) rsTransfer.push(ruralSites.indices.buffer as ArrayBuffer);
    const rsPatch: WorkerResponse = {
      type: 'tileSymbolPatch',
      epoch,
      coord,
      source: 'rural-sites',
      buffer: ruralSites,
    };
    scope.postMessage(rsPatch, rsTransfer);
  }
  if (end < coords.length) {
    pendingLandUsePatchTimer.now = setTimeout(() => {
      pendingLandUsePatchTimer.now = null;
      emitLandUsePatchBatch(gen, epoch, coords, end);
    }, 0);
  }
}

/** Part of `handleRequest`: the work for enableLandUseOverlay */
export function handleRequestEnableLandUseOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: 'enableLandUseOverlay'; epoch: number; coords: TileCoord[] };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) {
    return 'return' as const;
  }
  landUseOverlayActive.now = true;
  const gen = worldGeneration.now;
  ensureLandUseOverlaySources(gen);
  clearLandUsePatchTimer();
  if (msg.coords.length > 0) emitLandUsePatchBatch(gen, msg.epoch, msg.coords, 0);
  return 'return' as const;
}
