import type { CandidateBRequest, CandidateBResponse } from './protocol.js';
import {
  runCaptureRgba,
  runDispose,
  runInit,
  runReadStats,
  runSetCamera,
  runSetStyle,
  runStepFrame,
  runWaitForSettled,
  type CandidateBWorkerState,
} from './worker-runtime.js';

const state: CandidateBWorkerState = {
  engine: null,
  device: null,
  deviceLost: null,
  uncapturedError: null,
  lastGpuTimestampMs: null,
};

let queue: Promise<void> = Promise.resolve();

async function dispatch(
  req: CandidateBRequest,
): Promise<{ data: unknown; transfer?: Transferable[] }> {
  switch (req.type) {
    case 'init':
      return { data: await runInit(state, req) };
    case 'setStyle':
      runSetStyle(state, req.styleId);
      return { data: undefined };
    case 'setCamera':
      runSetCamera(state, req.cam.centerLon, req.cam.centerLat, req.cam.zoom);
      return { data: undefined };
    case 'waitForSettled':
      return { data: await runWaitForSettled(state) };
    case 'stepFrame':
      return { data: await runStepFrame(state, req) };
    case 'captureRgba': {
      const cap = await runCaptureRgba(state);
      return { data: cap, transfer: [cap.rgba.buffer] };
    }
    case 'getStats':
      return { data: runReadStats(state) };
    case 'dispose':
      runDispose(state);
      return { data: undefined };
  }
}

self.onmessage = (ev: MessageEvent<CandidateBRequest>) => {
  const req = ev.data;
  queue = queue.then(async () => {
    try {
      const { data, transfer } = await dispatch(req);
      const msg: CandidateBResponse = { id: req.id, ok: true, data };
      self.postMessage(msg, transfer ?? []);
    } catch (err) {
      const msg: CandidateBResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(msg);
    }
  });
};
