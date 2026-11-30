import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearSeismicPatchTimer, getOrBuildVoronoiTopology } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedFaultLinesSource,
  cachedSeismicZonesSource,
  currentState,
  minActiveEpoch,
  pendingSeismicPatchTimer,
  poolSlots,
  seismicOverlayActive,
  seismicOverlayEnabledGen,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildFaultLinesGeoJsonSource, buildSeismicZonesGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableSeismicOverlay */
export function handleRequestEnableSeismicOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableSeismicOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  seismicOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (seismicOverlayEnabledGen.now !== gen || !cachedSeismicZonesSource.now) {
    const topo = getOrBuildVoronoiTopology(currentState.now, gen);
    cachedSeismicZonesSource.now = buildSeismicZonesGeoJsonSource(currentState.now, topo);
    cachedFaultLinesSource.now = buildFaultLinesGeoJsonSource(currentState.now);
    tilePipeline.now.setSeismicSources(cachedSeismicZonesSource.now, cachedFaultLinesSource.now);
    seismicOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setSeis: TileWorkerRequest = {
          type: 'setSeismicSources',
          worldGen: gen,
          zones: cachedSeismicZonesSource.now,
          faults: cachedFaultLinesSource.now,
        };
        slot.worker.postMessage(setSeis);
      }
    }
  }
  clearSeismicPatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { zones, faults } = tilePipeline.now.compileSeismicTile(coord);
      const zTransfer: ArrayBuffer[] = [];
      if (zones.vertices.byteLength > 0) zTransfer.push(zones.vertices.buffer as ArrayBuffer);
      if (zones.indices.byteLength > 0) zTransfer.push(zones.indices.buffer as ArrayBuffer);
      const zPatch: WorkerResponse = {
        type: 'tilePolygonPatch',
        epoch: msg.epoch,
        coord,
        source: 'seismic-zones',
        buffer: zones,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(zPatch, zTransfer);

      const fTransfer: ArrayBuffer[] = [];
      if (faults.vertices.byteLength > 0) fTransfer.push(faults.vertices.buffer as ArrayBuffer);
      if (faults.indices.byteLength > 0) fTransfer.push(faults.indices.buffer as ArrayBuffer);
      const fPatch: WorkerResponse = {
        type: 'tileLinePatch',
        epoch: msg.epoch,
        coord,
        source: 'fault-lines',
        buffer: faults,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(fPatch, fTransfer);
    }
    if (end < coords.length) {
      pendingSeismicPatchTimer.now = setTimeout(() => {
        pendingSeismicPatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
