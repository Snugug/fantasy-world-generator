import { extractCityA11yDetails } from '@fantasy-maps/worldgen';
import type { WorkerResponse } from '../protocol.js';
import type { HandleRequestArgs } from './handle-request-args.js';
import { currentState, minActiveEpoch, resolveSettlementGeometry } from './resolve-rural-site-geometry.js';

/** Part of `handleRequest`: the work for requestCityA11y */
export function handleRequestRequestCityA11y(args: HandleRequestArgs) {
  const msg = args.msg as { type: "requestCityA11y"; requestId: number; epoch: number; settlementId: number; };
  if (!currentState.now || msg.epoch < minActiveEpoch.now) return 'return' as const;
  const settlement = currentState.now.settlements.find((s) => s.id === msg.settlementId);
  if (!settlement) return 'return' as const;
  const geom = resolveSettlementGeometry(currentState.now, settlement);
  const { wards, landmarks } = extractCityA11yDetails(currentState.now, settlement, geom);
  const response: WorkerResponse = {
    type: 'cityA11y',
    requestId: msg.requestId,
    epoch: msg.epoch,
    settlementId: msg.settlementId,
    wards,
    landmarks,
  };
  self.postMessage(response);
  return 'return' as const;
  return undefined;
}
