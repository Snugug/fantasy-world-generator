import type { GeoBounds } from '@fantasy-maps/core';
import type { TileWorkerRequest } from '../tile.worker.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  activeTileScopeKey,
  cityGeometryCache,
  editRevision,
  poolSlots,
  tileCacheDb,
  worldGeneration,
} from './resolve-rural-site-geometry.js';

/** Part of `handleRequest`: the work for invalidateSettlement */
export function handleRequestInvalidateSettlement(args: HandleRequestArgs) {
  const msg = args.msg as { type: "invalidateSettlement"; settlementId: number; bounds?: GeoBounds; };
  editRevision.now++;
  cityGeometryCache.delete(msg.settlementId);
  for (const slot of poolSlots.now) {
    if (slot.ready && slot.worldGen === worldGeneration.now) {
      slot.worker.postMessage({
        type: 'invalidateSettlement',
        worldGen: worldGeneration.now,
        settlementId: msg.settlementId,
      } satisfies TileWorkerRequest);
    }
  }
  if (activeTileScopeKey.now) {
    void tileCacheDb.invalidateSettlement(activeTileScopeKey.now, msg.settlementId, msg.bounds);
  }
  return 'return' as const;
  return undefined;
}
