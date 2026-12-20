import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import {
  BakeoffPreparedWorld,
  BakeoffWebGpuGpuEngine,
  BakeoffWebGpuGpuPrecompile,
} from '../../../../worldgen/wasm/fmg_wasm.js';
import { buildBakeoffGlyphAtlas, packBakeoffGlyphMetrics } from '../atlas.js';
import { bakeoffRayonThreads } from '../telemetry.js';
import {
  computeGpuTimestampMs,
  GPU_MAP_MODE_READ,
  requestWebGpuDevice,
  stripRgbaRowPadding,
  type CandidateARequest,
  type CandidateAResponse,
} from './protocol.js';

const PAN_UPLOAD_BUDGET_MS = 4.0;

interface TimestampSlotInfo {
  slot: number;
  buffer: GPUBuffer;
  hasCompute: boolean;
}

interface WorkerState {
  engine: BakeoffWebGpuGpuEngine | null;
  device: GPUDevice | null;
  deviceLost: string | null;
  lastGpuTimestampMs: number | null;
  disposed: boolean;
}

const state: WorkerState = {
  engine: null,
  device: null,
  deviceLost: null,
  lastGpuTimestampMs: null,
  disposed: false,
};

function requireActive(): { eng: BakeoffWebGpuGpuEngine; dev: GPUDevice } {
  if (state.deviceLost) throw new Error(`WebGPU device lost: ${state.deviceLost}`);
  if (!state.engine || !state.device) throw new Error('Candidate A worker not initialized');
  return { eng: state.engine, dev: state.device };
}

function scheduleTimestampReadback(eng: BakeoffWebGpuGpuEngine): void {
  const info = eng.take_timestamp_slot() as TimestampSlotInfo | null;
  if (!info) return;
  void info.buffer
    .mapAsync(GPU_MAP_MODE_READ)
    .then(() => {
      if (state.disposed || state.engine !== eng) return;
      const view = new BigUint64Array(info.buffer.getMappedRange());
      const ms = computeGpuTimestampMs(view, info.hasCompute);
      if (ms !== null) state.lastGpuTimestampMs = ms;
      info.buffer.unmap();
      eng.release_timestamp_slot(info.slot);
    })
    .catch(() => {
      if (!state.disposed && state.engine === eng) eng.release_timestamp_slot(info.slot);
    });
}

async function runInit(req: Extract<CandidateARequest, { type: 'init' }>) {
  state.disposed = false;
  state.deviceLost = null;
  state.lastGpuTimestampMs = null;

  const tBoot0 = performance.now();
  const [, gpu] = await Promise.all([
    initWorldgen({ threads: bakeoffRayonThreads() }),
    requestWebGpuDevice(),
  ]);
  state.device = gpu.device;
  void gpu.device.lost.then((info) => {
    state.deviceLost = info?.message || info?.reason || 'unknown';
  });
  const precompile = new BakeoffWebGpuGpuPrecompile(
    gpu.device,
    gpu.preferredFormat,
    gpu.float32Filterable,
    gpu.timestampQuery,
  );
  const pipelinesPromise = Promise.all(precompile.start_async_pipelines());
  const bootMs = performance.now() - tBoot0;

  const tGen0 = performance.now();
  const paramsJsb = encodeJsb({
    worldSeed: req.world.seed,
    template: req.world.templateId,
    targetCellCount: req.world.targetCellCount,
  });
  const prepared = BakeoffPreparedWorld.generate(paramsJsb);
  try {
    const atlas = buildBakeoffGlyphAtlas(prepared.extra_chars());
    const metrics = packBakeoffGlyphMetrics(atlas);
    const resolvedPipelines = await pipelinesPromise;
    state.engine = BakeoffWebGpuGpuEngine.from_prepared(
      req.canvas,
      precompile,
      resolvedPipelines,
      prepared,
      req.widthCssPx,
      req.heightCssPx,
      req.dpr,
      metrics,
      atlas.alphaTexels,
      atlas.width,
      atlas.height,
      req.styleId,
    );
  } finally {
    prepared.free();
    precompile.free();
  }
  const worldGenMs = performance.now() - tGen0;
  const cap = state.engine.capital_coords();
  return { bootMs, worldGenMs, capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 } };
}

async function runCaptureRgba() {
  const { eng } = requireActive();
  const staging = eng.prepare_capture_buffer();
  const dims = eng.capture_dims();
  const [width, height, bytesPerRow] = [dims[0] ?? 1, dims[1] ?? 1, dims[2] ?? 256];
  try {
    await staging.mapAsync(GPU_MAP_MODE_READ);
    const mapped = new Uint8Array(staging.getMappedRange());
    return { width, height, rgba: stripRgbaRowPadding(mapped, width, height, bytesPerRow) };
  } finally {
    try {
      staging.unmap();
    } catch {
      // Buffer may already be unmapped on error.
    }
    staging.destroy();
  }
}

async function dispatch(
  req: CandidateARequest,
): Promise<{ data: unknown; transfer?: Transferable[] }> {
  switch (req.type) {
    case 'init':
      return { data: await runInit(req) };
    case 'setStyle':
      requireActive().eng.set_style(req.styleId);
      return { data: undefined };
    case 'setCamera':
      requireActive().eng.set_camera(req.cam.centerLon, req.cam.centerLat, req.cam.zoom);
      return { data: undefined };
    case 'waitForSettled': {
      const { eng, dev } = requireActive();
      const t0 = performance.now();
      const frameCount = eng.settle_all(t0);
      scheduleTimestampReadback(eng);
      await dev.queue.onSubmittedWorkDone();
      return { data: { settleMs: performance.now() - t0, frameCount } };
    }
    case 'stepFrame': {
      const { eng, dev } = requireActive();
      eng.set_camera(req.cam.centerLon, req.cam.centerLat, req.cam.zoom);
      const t0 = performance.now();
      eng.pump_and_render(t0, PAN_UPLOAD_BUDGET_MS);
      scheduleTimestampReadback(eng);
      const cpuMs = performance.now() - t0;
      if (req.waitGpuDone) await dev.queue.onSubmittedWorkDone();
      return {
        data: {
          cpuMs,
          gpuDoneMs: performance.now() - t0,
          gpuTimestampMs: state.lastGpuTimestampMs,
        },
      };
    }
    case 'captureRgba': {
      const cap = await runCaptureRgba();
      return { data: cap, transfer: [cap.rgba.buffer] };
    }
    case 'getStats':
      return { data: JSON.parse(requireActive().eng.stats_json()) };
    case 'dispose':
      state.disposed = true;
      state.engine?.dispose();
      state.engine?.free();
      state.engine = null;
      state.device?.destroy();
      state.device = null;
      return { data: undefined };
  }
}

// Strict serialized promise queue prevents concurrent WASM access or use-after-free on dispose.
let messageQueue: Promise<void> = Promise.resolve();

self.onmessage = (ev: MessageEvent<CandidateARequest>) => {
  const req = ev.data;
  messageQueue = messageQueue.then(async () => {
    try {
      const { data, transfer } = await dispatch(req);
      const msg: CandidateAResponse = { id: req.id, ok: true, data };
      self.postMessage(msg, transfer ?? []);
    } catch (err) {
      const msg: CandidateAResponse = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      self.postMessage(msg);
    }
  });
};
