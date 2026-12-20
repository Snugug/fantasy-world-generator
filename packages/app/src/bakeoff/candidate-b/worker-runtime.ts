import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import {
  BakeoffPreparedWorld,
  BakeoffWebGpuEngine,
  BakeoffWebGpuPrecompile,
} from '../../../../worldgen/wasm/fmg_wasm.js';
import { buildBakeoffGlyphAtlas, packBakeoffGlyphMetrics } from '../atlas.js';
import { bakeoffRayonThreads } from '../telemetry.js';
import {
  GPU_MAP_MODE_READ,
  requestWebGpuDevice,
  stripRgbaRowPadding,
  type CandidateBRequest,
  type MinimalGpuBuffer,
  type MinimalGpuDevice,
} from './protocol.js';

const SETTLE_TIMEOUT_MS = 90_000;
const PAN_UPLOAD_BUDGET_MS = 4.0;

export interface CandidateBWorkerState {
  engine: BakeoffWebGpuEngine | null;
  device: MinimalGpuDevice | null;
  deviceLost: string | null;
  uncapturedError: string | null;
  lastGpuTimestampMs: number | null;
}

function requireActive(state: CandidateBWorkerState): {
  eng: BakeoffWebGpuEngine;
  dev: MinimalGpuDevice;
} {
  if (state.deviceLost) throw new Error(`WebGPU device lost: ${state.deviceLost}`);
  if (state.uncapturedError) {
    const msg = state.uncapturedError;
    state.uncapturedError = null;
    throw new Error(`WebGPU uncaptured error: ${msg}`);
  }
  if (!state.engine || !state.device) throw new Error('Candidate B worker not initialized');
  return { eng: state.engine, dev: state.device };
}

function scheduleTimestampReadback(
  state: CandidateBWorkerState,
  eng: BakeoffWebGpuEngine,
): Promise<void> | null {
  const slot = eng.take_submitted_timestamp_slot();
  if (slot < 0) return null;
  const buf = eng.timestamp_readback_buffer(slot) as unknown as MinimalGpuBuffer | undefined;
  if (!buf) {
    eng.release_timestamp_slot(slot);
    return null;
  }
  return buf.mapAsync(GPU_MAP_MODE_READ).then(
    () => {
      if (state.engine !== eng) {
        try {
          buf.unmap();
        } catch {
          // Ignore if buffer was destroyed on dispose.
        }
        return;
      }
      const view = new BigUint64Array(buf.getMappedRange());
      const sceneNs = (view[1] ?? 0n) >= (view[0] ?? 0n) ? Number((view[1] ?? 0n) - (view[0] ?? 0n)) : 0;
      const postNs = (view[3] ?? 0n) >= (view[2] ?? 0n) ? Number((view[3] ?? 0n) - (view[2] ?? 0n)) : 0;
      buf.unmap();
      state.lastGpuTimestampMs = (sceneNs + postNs) / 1_000_000;
      eng.release_timestamp_slot(slot);
    },
    () => {
      if (state.engine === eng) eng.release_timestamp_slot(slot);
    },
  );
}

function attachDeviceListeners(state: CandidateBWorkerState, device: MinimalGpuDevice): void {
  state.device = device;
  state.deviceLost = null;
  state.uncapturedError = null;
  state.lastGpuTimestampMs = null;
  device.addEventListener?.('uncapturederror', (ev) => {
    state.uncapturedError ??= ev.error?.message || 'unknown WebGPU error';
  });
  void device.lost.then((info) => {
    state.deviceLost = info?.message || info?.reason || 'unknown';
  });
}

export async function runInit(
  state: CandidateBWorkerState,
  req: Extract<CandidateBRequest, { type: 'init' }>,
) {
  const tBoot0 = performance.now();
  await initWorldgen({ threads: bakeoffRayonThreads() });
  const { device, preferredFormat, float32Filterable, timestampQuery } =
    await requestWebGpuDevice();
  attachDeviceListeners(state, device);

  const precompile = BakeoffWebGpuPrecompile.start(
    device as unknown as GPUDevice,
    preferredFormat,
    float32Filterable,
  );
  const pipelinesPromise = Promise.all(
    precompile.take_promises() as Promise<GPURenderPipeline>[],
  );
  void pipelinesPromise.catch(() => {});
  const bootMs = performance.now() - tBoot0;

  const tWorld0 = performance.now();
  const paramsJsb = encodeJsb({
    worldSeed: req.world.seed,
    template: req.world.templateId,
    targetCellCount: req.world.targetCellCount,
  });
  let prepared: BakeoffPreparedWorld | null = null;
  try {
    prepared = BakeoffPreparedWorld.generate(paramsJsb);
    const atlas = buildBakeoffGlyphAtlas(prepared.extra_chars());
    const packedMetrics = packBakeoffGlyphMetrics(atlas);
    const resolvedPipelines = await pipelinesPromise;
    state.engine = BakeoffWebGpuEngine.from_prepared(
      req.canvas, device as unknown as GPUDevice, preferredFormat, timestampQuery,
      req.widthCssPx, req.heightCssPx, req.dpr,
      prepared, precompile, resolvedPipelines, packedMetrics,
      atlas.alphaTexels, atlas.width, atlas.height, req.styleId,
    );
  } finally {
    prepared?.free();
    precompile.free();
  }
  const worldGenMs = performance.now() - tWorld0;
  const cap = state.engine.capital_coords();
  return { bootMs, worldGenMs, capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 } };
}

export async function runWaitForSettled(state: CandidateBWorkerState) {
  const { eng, dev } = requireActive(state);
  const t0 = performance.now();
  let pending = eng.pump_tiles(1000.0);
  while (pending > 0) {
    if (performance.now() - t0 > SETTLE_TIMEOUT_MS) {
      throw new Error(`Candidate B waitForSettled timed out with ${pending} pending tiles`);
    }
    await new Promise((r) => setTimeout(r, 2));
    if (eng.ready_tiles() > 0 || eng.in_flight_tiles() === 0) {
      pending = eng.pump_tiles(1000.0);
    }
  }
  eng.render_current_frame(performance.now());
  const tsReadback = scheduleTimestampReadback(state, eng);
  await dev.queue.onSubmittedWorkDone();
  if (tsReadback) await tsReadback;
  return { settleMs: performance.now() - t0, frameCount: 1 };
}

export async function runStepFrame(
  state: CandidateBWorkerState,
  req: Extract<CandidateBRequest, { type: 'stepFrame' }>,
) {
  const { eng, dev } = requireActive(state);
  eng.set_camera(req.cam.centerLon, req.cam.centerLat, req.cam.zoom);
  const t0 = performance.now();
  eng.pump_and_render(t0, PAN_UPLOAD_BUDGET_MS);
  const cpuMs = performance.now() - t0;
  const tsReadback = scheduleTimestampReadback(state, eng);
  if (req.waitGpuDone) {
    await dev.queue.onSubmittedWorkDone();
    const gpuDoneMs = performance.now() - t0;
    if (tsReadback) await tsReadback;
    return { cpuMs, gpuDoneMs, gpuTimestampMs: state.lastGpuTimestampMs };
  }
  return { cpuMs, gpuDoneMs: cpuMs, gpuTimestampMs: state.lastGpuTimestampMs };
}

export async function runCaptureRgba(state: CandidateBWorkerState) {
  const { eng } = requireActive(state);
  const staging = eng.prepare_capture_buffer() as unknown as MinimalGpuBuffer;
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
      // Ignore if unmapped before failure.
    }
    staging.destroy();
    eng.release_capture_target();
  }
}

export function runDispose(state: CandidateBWorkerState): void {
  state.engine?.dispose();
  state.engine?.free();
  state.engine = null;
  state.device?.destroy();
  state.device = null;
  state.lastGpuTimestampMs = null;
}

export function runReadStats(state: CandidateBWorkerState): unknown {
  return JSON.parse(requireActive(state).eng.stats_json());
}

export function runSetStyle(state: CandidateBWorkerState, styleId: string): void {
  requireActive(state).eng.set_style(styleId);
}

export function runSetCamera(
  state: CandidateBWorkerState,
  lon: number,
  lat: number,
  zoom: number,
): void {
  requireActive(state).eng.set_camera(lon, lat, zoom);
}
