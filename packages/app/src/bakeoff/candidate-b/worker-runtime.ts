import { ARCHITECTURAL_LABEL_EXTRA_CHARS } from '@fantasy-maps/core';
import { buildSdfGlyphAtlas } from '@fantasy-maps/tiles';
import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import { BakeoffWebGpuEngine } from '../../../../worldgen/wasm/fmg_wasm.js';
import {
  DEFAULT_ASCII_CHARSET,
  GPU_MAP_MODE_READ,
  packGlyphMetrics,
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
}

function requireActive(state: CandidateBWorkerState): {
  eng: BakeoffWebGpuEngine;
  dev: MinimalGpuDevice;
} {
  if (state.deviceLost) throw new Error(`WebGPU device lost: ${state.deviceLost}`);
  if (!state.engine || !state.device) throw new Error('Candidate B worker not initialized');
  return { eng: state.engine, dev: state.device };
}

export async function runInit(
  state: CandidateBWorkerState,
  req: Extract<CandidateBRequest, { type: 'init' }>,
) {
  const threads = Math.max(1, Math.min(12, Math.floor((navigator.hardwareConcurrency || 4) - 1)));
  await initWorldgen({ threads });
  const { device, preferredFormat, float32Filterable } = await requestWebGpuDevice();
  state.device = device;
  state.deviceLost = null;
  void device.lost.then((info) => {
    state.deviceLost = info?.message || info?.reason || 'unknown';
  });

  const atlas = buildSdfGlyphAtlas(DEFAULT_ASCII_CHARSET + ARCHITECTURAL_LABEL_EXTRA_CHARS);
  const packedMetrics = packGlyphMetrics(atlas);
  const paramsJsb = encodeJsb({
    worldSeed: req.world.seed,
    template: req.world.templateId,
    targetCellCount: req.world.targetCellCount,
  });

  const t0 = performance.now();
  state.engine = new BakeoffWebGpuEngine(
    req.canvas,
    device as unknown as GPUDevice,
    preferredFormat,
    float32Filterable,
    req.widthCssPx,
    req.heightCssPx,
    req.dpr,
    paramsJsb,
    packedMetrics,
    atlas.alphaTexels,
    atlas.width,
    atlas.height,
    req.styleId,
  );
  const worldGenMs = performance.now() - t0;
  const cap = state.engine.capital_coords();
  return { worldGenMs, capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 } };
}

export async function runWaitForSettled(state: CandidateBWorkerState) {
  const { eng, dev } = requireActive(state);
  const t0 = performance.now();
  let frameCount = 0;
  while (true) {
    const pending = eng.pump_and_render(performance.now(), 1000.0);
    frameCount++;
    if (pending === 0) break;
    if (performance.now() - t0 > SETTLE_TIMEOUT_MS) {
      throw new Error(`Candidate B waitForSettled timed out with ${pending} pending tiles`);
    }
    await new Promise((r) => setTimeout(r, 2));
  }
  await dev.queue.onSubmittedWorkDone();
  return { settleMs: performance.now() - t0, frameCount };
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
  if (req.waitGpuDone) await dev.queue.onSubmittedWorkDone();
  return { cpuMs, gpuDoneMs: performance.now() - t0 };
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
  }
}

export function runDispose(state: CandidateBWorkerState): void {
  state.engine?.dispose();
  state.engine?.free();
  state.engine = null;
  state.device?.destroy();
  state.device = null;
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
