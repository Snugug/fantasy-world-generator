import './init-worldgen.js';
import { completeTransportNetworksFromJsb } from '@fantasy-maps/worldgen';

/**
 * Plans rail, airships and teleportation for a world that was generated without them, away from
 * the world worker, which goes on serving tiles and hit tests for the map already shown.
 * Worlds cross as transferable JSB byte buffers (zero structuredClone / JS encode-decode).
 */
export interface TransportJob {
  jobId: number;
  jsbBytes: Uint8Array;
}

export type TransportJobResult =
  | { jobId: number; jsbBytes: Uint8Array; elapsedMs: number }
  | { jobId: number; error: string };

self.onmessage = (event: MessageEvent<TransportJob>) => {
  const { jobId, jsbBytes } = event.data;
  try {
    const t0 = performance.now();
    const outBytes = completeTransportNetworksFromJsb(jsbBytes);
    const reply: TransportJobResult = { jobId, jsbBytes: outBytes, elapsedMs: performance.now() - t0 };
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(reply, [outBytes.buffer]);
  } catch (err) {
    const reply: TransportJobResult = { jobId, error: err instanceof Error ? err.message : String(err) };
    self.postMessage(reply);
  }
};
