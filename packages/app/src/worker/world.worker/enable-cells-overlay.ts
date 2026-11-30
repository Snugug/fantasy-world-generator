import type { WorkerResponse } from '../protocol.js';
import type { TileWorkerRequest } from '../tile.worker.js';
import { clearCellsPatchTimer } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  cachedCellsSource,
  cellsOverlayActive,
  cellsOverlayEnabledGen,
  currentState,
  minActiveEpoch,
  pendingCellsPatchTimer,
  poolSlots,
  tilePipeline,
  worldGeneration,
} from './resolve-rural-site-geometry.js';
import type { TileCoord } from '@fantasy-maps/core';
import { buildCellsGeoJsonSource } from '@fantasy-maps/tiles';

/** Part of `handleRequest`: the work for enableCellsOverlay */
export function handleRequestEnableCellsOverlay(args: HandleRequestArgs) {
  const msg = args.msg as { type: "enableCellsOverlay"; epoch: number; coords: TileCoord[]; };
  if (!tilePipeline.now || !currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  cellsOverlayActive.now = true;
  const gen = worldGeneration.now;
  if (cellsOverlayEnabledGen.now !== gen || !cachedCellsSource.now) {
    cachedCellsSource.now = buildCellsGeoJsonSource(currentState.now);
    tilePipeline.now.setCellsSource(cachedCellsSource.now);
    cellsOverlayEnabledGen.now = gen;
    for (const slot of poolSlots.now) {
      if (slot.ready && slot.worldGen === gen) {
        const setCells: TileWorkerRequest = {
          type: 'setCellsSource',
          worldGen: gen,
          source: cachedCellsSource.now,
        };
        slot.worker.postMessage(setCells);
      }
    }
  }
  clearCellsPatchTimer();
  const coords = msg.coords;
  const BATCH_SIZE = 16;
  const emitBatch = (startIdx: number): void => {
    if (gen !== worldGeneration.now || !tilePipeline.now || msg.epoch < minActiveEpoch.now) return;
    const end = Math.min(coords.length, startIdx + BATCH_SIZE);
    for (let i = startIdx; i < end; i++) {
      const coord = coords[i]!;
      const { buffer, transferables } = tilePipeline.now.compileCellsTile(coord);
      const patch: WorkerResponse = {
        type: 'tileLinePatch',
        epoch: msg.epoch,
        coord,
        source: 'cells',
        buffer,
      };
      (self as unknown as DedicatedWorkerGlobalScope).postMessage(patch, transferables);
    }
    if (end < coords.length) {
      pendingCellsPatchTimer.now = setTimeout(() => {
        pendingCellsPatchTimer.now = null;
        emitBatch(end);
      }, 0);
    }
  };
  if (coords.length > 0) emitBatch(0);
  return 'return' as const;
  return undefined;
}
