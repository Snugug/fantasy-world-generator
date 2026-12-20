import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import {
  BakeoffPreparedWorld,
  BakeoffWebGl2Engine,
} from '../../../../worldgen/wasm/fmg_wasm.js';
import { buildBakeoffGlyphAtlas, packBakeoffGlyphMetrics } from '../atlas.js';
import { bakeoffRayonThreads } from '../telemetry.js';
import type { CandidateCRequest, CandidateCResponse } from './index.js';

const SETTLE_TIMEOUT_MS = 90_000;
const PAN_UPLOAD_BUDGET_MS = 4.0;

let engine: BakeoffWebGl2Engine | null = null;
let queue: Promise<void> = Promise.resolve();

function disposeEngine(): void {
  if (!engine) return;
  try {
    engine.dispose();
  } finally {
    engine.free();
    engine = null;
  }
}

async function waitForSettled(
  eng: BakeoffWebGl2Engine,
): Promise<{ settleMs: number; frameCount: number }> {
  const t0 = performance.now();
  let pending = eng.pump_tiles(0);
  while (pending > 0) {
    if (performance.now() - t0 > SETTLE_TIMEOUT_MS) {
      throw new Error(`CandidateC waitForSettled timed out with ${pending} pending tiles`);
    }
    await new Promise<void>((r) => setTimeout(r, 2));
    if (eng.ready_tiles() > 0 || eng.pending_tiles() === 0) {
      pending = eng.pump_tiles(0);
    }
  }
  eng.pump_and_render(performance.now(), 0, false);
  eng.finish_gpu();
  return { settleMs: performance.now() - t0, frameCount: 1 };
}

async function handleInit(msg: Extract<CandidateCRequest, { type: 'init' }>) {
  const tBoot0 = performance.now();
  await initWorldgen({ threads: bakeoffRayonThreads() });
  disposeEngine();
  const eng = BakeoffWebGl2Engine.new_context(
    msg.canvas,
    msg.widthCssPx,
    msg.heightCssPx,
    msg.dpr,
    msg.styleId,
  );
  engine = eng;
  const bootMs = performance.now() - tBoot0;

  const paramsJsb = encodeJsb({
    worldSeed: msg.world.seed,
    template: msg.world.templateId,
    targetCellCount: msg.world.targetCellCount,
  });
  const tWorld0 = performance.now();
  let prepared: BakeoffPreparedWorld | null = null;
  try {
    prepared = BakeoffPreparedWorld.generate(paramsJsb);
    const atlas = buildBakeoffGlyphAtlas(prepared.extra_chars());
    const metrics = packBakeoffGlyphMetrics(atlas);
    eng.attach_world(prepared, metrics, atlas.alphaTexels, atlas.width, atlas.height);
  } catch (err) {
    disposeEngine();
    throw err;
  } finally {
    prepared?.free();
  }
  const worldGenMs = performance.now() - tWorld0;
  const cap = eng.capital_coords();
  return {
    result: { bootMs, worldGenMs, capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 } },
  };
}

function handleStepFrame(
  eng: BakeoffWebGl2Engine,
  msg: Extract<CandidateCRequest, { type: 'stepFrame' }>,
) {
  eng.set_camera(msg.cam.centerLon, msg.cam.centerLat, msg.cam.zoom);
  const t0 = performance.now();
  eng.pump_and_render(t0, PAN_UPLOAD_BUDGET_MS, false);
  const cpuMs = performance.now() - t0;
  if (msg.waitGpuDone) eng.finish_gpu();
  const gpuDoneMs = performance.now() - t0;
  const rawTs = eng.last_gpu_timestamp_ms();
  const gpuTimestampMs = typeof rawTs === 'number' && Number.isFinite(rawTs) ? rawTs : null;
  return { result: { cpuMs, gpuDoneMs, gpuTimestampMs } };
}

async function handleMessage(
  msg: CandidateCRequest,
): Promise<{ result: unknown; transfer?: Transferable[] }> {
  if (msg.type === 'init') return handleInit(msg);
  if (msg.type === 'dispose') {
    disposeEngine();
    return { result: undefined };
  }
  if (!engine) throw new Error(`CandidateC worker received '${msg.type}' before init`);
  switch (msg.type) {
    case 'setStyle':
      engine.set_style(msg.styleId);
      return { result: undefined };
    case 'setCamera':
      engine.set_camera(msg.cam.centerLon, msg.cam.centerLat, msg.cam.zoom);
      return { result: undefined };
    case 'waitForSettled':
      return { result: await waitForSettled(engine) };
    case 'stepFrame':
      return handleStepFrame(engine, msg);
    case 'captureRgba': {
      const rgba = engine.capture_rgba();
      const dims = engine.capture_dims();
      return {
        result: { width: dims[0] ?? 0, height: dims[1] ?? 0, rgba },
        transfer: [rgba.buffer],
      };
    }
    case 'getStats':
      return { result: JSON.parse(engine.stats_json()) };
  }
}

self.onmessage = (ev: MessageEvent<CandidateCRequest>) => {
  const msg = ev.data;
  const { id } = msg;
  queue = queue.then(async () => {
    try {
      const { result, transfer } = await handleMessage(msg);
      self.postMessage(
        { id, ok: true, result } satisfies CandidateCResponse,
        transfer ?? [],
      );
    } catch (err: unknown) {
      self.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies CandidateCResponse);
    }
  });
};
