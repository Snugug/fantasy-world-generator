import type { WorldState } from '@fantasy-maps/core';
import './init-worldgen.js';
import { completeTransportNetworks } from '@fantasy-maps/worldgen';

/**
 * Plans rail, airships and teleportation for a world that was generated without them, away from
 * the world worker, which goes on serving tiles and hit tests for the map already shown.
 */
export interface TransportJob {
  jobId: number;
  state: WorldState;
}

export type TransportJobResult = { jobId: number; state: WorldState; elapsedMs: number } | { jobId: number; error: string };

self.onmessage = (event: MessageEvent<TransportJob>) => {
  const { jobId, state } = event.data;
  let reply: TransportJobResult;
  try {
    const t0 = performance.now();
    completeTransportNetworks(state);
    reply = { jobId, state, elapsedMs: performance.now() - t0 };
  } catch (err) {
    reply = { jobId, error: err instanceof Error ? err.message : String(err) };
  }
  self.postMessage(reply);
};
