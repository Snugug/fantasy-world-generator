import { computeSettlementSignature } from '../tile-cache-db.js';
import { broadcastCityGeometry } from './deliver-tile-payload.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import {
  activeTileScopeKey,
  cityGeometryCache,
  currentState,
  minActiveEpoch,
  rememberCityGeometry,
  resolveSettlementGeometry,
  tileCacheDb,
  worldGeneration,
} from './resolve-rural-site-geometry.js';

/** Part of `handleRequest`: the work for prewarmSettlement */
export function handleRequestPrewarmSettlement(args: HandleRequestArgs) {
  const msg = args.msg as { type: "prewarmSettlement"; epoch: number; settlementId: number; };
  if (!currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  const settlement = currentState.now.settlements.find((s) => s.id === msg.settlementId);
  if (!settlement || settlement.realizedGeometry || cityGeometryCache.has(settlement.id)) return 'return' as const;
  const state = currentState.now;
  const gen = worldGeneration.now;
  const scopeKey = activeTileScopeKey.now;
  if (scopeKey) {
    const sig = computeSettlementSignature(state, settlement);
    void tileCacheDb.loadCity(scopeKey, settlement.id, sig).then((cached) => {
      if (gen !== worldGeneration.now || currentState.now !== state) return;
      if (cached) {
        rememberCityGeometry(settlement.id, cached, false);
        broadcastCityGeometry(settlement.id, cached);
      } else {
        resolveSettlementGeometry(state, settlement);
      }
    });
  } else {
    resolveSettlementGeometry(state, settlement);
  }
  return 'return' as const;
  return undefined;
}
