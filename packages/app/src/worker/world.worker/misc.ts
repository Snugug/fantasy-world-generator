// Set-up.
import type { WorkerRequest, WorkerResponse } from '../protocol.js';
import { handleRequest } from './handle-request.js';
import { markWasmReady } from './renderer-host.js';

// `init-worldgen.ts` completed top-level `await initWorldgen()` before this module evaluated.
markWasmReady();

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    handleRequest(msg);
  } catch (err) {
    console.error('[world.worker] request failed:', msg.type, err);
    const reqId = 'requestId' in msg ? msg.requestId : 0;
    const response: WorkerResponse = {
      type: 'error',
      requestId: reqId,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(response);
  }
};
