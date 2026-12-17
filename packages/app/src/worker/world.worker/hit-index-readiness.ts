// `whenHitIndexReady`, `settleHitIndexIfReady`.
import {
  currentState,
  firstTilesReady,
  pendingTileQueue,
  poolSlots,
  resolveRuralSiteGeometry,
  resolveSettlementGeometry,
  spatialIndex,
} from './resolve-rural-site-geometry.js';
import { SpatialQueryEngine } from '@fantasy-maps/tiles';

/** Those waiting for the spatial index, answered together the moment it can be built. */
let waiting: Array<(index: SpatialQueryEngine) => void> = [];

/** True while the visible tiles of the world are still being compiled. */
function tilesBusy(): boolean {
  return !firstTilesReady.now || pendingTileQueue.length > 0 || poolSlots.now.some((s) => s.busyJob !== null);
}

/**
 * Builds the spatial index if it can be built now (a world is open and its tiles are not being
 * compiled: building it must never hold up first paint) and hands it to everyone waiting on it.
 * The tile compiler calls this whenever it finishes work or first paint is done.
 */
export function settleHitIndexIfReady(): void {
  const state = currentState.now;
  if (waiting.length === 0 || !state) return;
  if (!spatialIndex.now) {
    if (tilesBusy()) return;
    spatialIndex.now = new SpatialQueryEngine(state, resolveSettlementGeometry, resolveRuralSiteGeometry);
  }
  const index = spatialIndex.now;
  const ready = waiting;
  waiting = [];
  for (const resolve of ready) resolve(index);
}

/** The spatial index of the open world, once it exists or can be built without delaying tiles. */
export function whenHitIndexReady(): Promise<SpatialQueryEngine> {
  if (spatialIndex.now) return Promise.resolve(spatialIndex.now);
  const ready = new Promise<SpatialQueryEngine>((resolve) => waiting.push(resolve));
  settleHitIndexIfReady();
  return ready;
}
