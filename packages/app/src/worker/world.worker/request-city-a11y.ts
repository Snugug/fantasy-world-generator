import { extractCityA11yDetails } from '@fantasy-maps/worldgen';
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { currentState, resolveSettlementGeometry } from './world-state.js';

export function handleRequestCityA11y(
  msg: Extract<WorkerRequest, { type: 'requestCityA11y' }>,
): void {
  const state = currentState.now;
  if (!state) return;
  const settlement = state.settlements.find((s) => s.id === msg.settlementId);
  if (!settlement) return;
  const geom = resolveSettlementGeometry(state, settlement);
  const { wards, landmarks } = extractCityA11yDetails(state, settlement, geom);
  const response: WorkerResponse = {
    type: 'cityA11y',
    requestId: msg.requestId,
    epoch: msg.epoch,
    settlementId: msg.settlementId,
    wards,
    landmarks,
  };
  self.postMessage(response);
}
