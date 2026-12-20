import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import {
  BakeoffPreparedWorld,
  BakeoffWebGl2GpuEngine,
} from '../../../../worldgen/wasm/fmg_wasm.js';
import { buildBakeoffGlyphAtlas, packBakeoffGlyphMetrics } from '../atlas.js';
import { bakeoffRayonThreads } from '../telemetry.js';
import type { CandidateDRequest, CandidateDResponse } from './protocol.js';

const SETTLE_TIMEOUT_MS = 90_000;
const PAN_MAX_RTT_TILES = 4;

let engine: BakeoffWebGl2GpuEngine | null = null;
let opChain: Promise<void> = Promise.resolve();

async function waitForSettled(
  eng: BakeoffWebGl2GpuEngine,
): Promise<{ settleMs: number; frameCount: number }> {
  const t0 = performance.now();
  let frameCount = 1;
  let pending = eng.render_frame(t0, 0, true, false);
  while (pending > 0) {
    if (performance.now() - t0 > SETTLE_TIMEOUT_MS) {
      throw new Error(`CandidateD waitForSettled timed out with ${pending} pending items`);
    }
    await new Promise<void>((r) => setTimeout(r, 2));
    pending = eng.render_frame(performance.now(), 0, true, false);
    frameCount++;
  }
  eng.render_frame(performance.now(), 0, true, true);
  return { settleMs: performance.now() - t0, frameCount: frameCount + 1 };
}

async function handleInit(msg: Extract<CandidateDRequest, { type: 'init' }>) {
  const tBoot0 = performance.now();
  await initWorldgen({ threads: bakeoffRayonThreads() });
  if (engine) {
    engine.dispose();
    engine.free();
    engine = null;
  }
  engine = BakeoffWebGl2GpuEngine.new_context(
    msg.canvas,
    msg.widthCssPx,
    msg.heightCssPx,
    msg.dpr,
    msg.styleId,
  );
  const bootMs = performance.now() - tBoot0;

  const tGen0 = performance.now();
  const paramsJsb = encodeJsb({
    worldSeed: msg.world.seed,
    template: msg.world.templateId,
    targetCellCount: msg.world.targetCellCount,
  });
  const prepared = BakeoffPreparedWorld.generate(paramsJsb);
  try {
    const atlas = buildBakeoffGlyphAtlas(prepared.extra_chars());
    const metrics = packBakeoffGlyphMetrics(atlas);
    engine.attach_world(prepared, metrics, atlas.alphaTexels, atlas.width, atlas.height);
  } finally {
    prepared.free();
  }
  const worldGenMs = performance.now() - tGen0;
  const cap = engine.capital_coords();
  return {
    result: {
      bootMs,
      worldGenMs,
      capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 },
    },
  };
}

function handleStepFrame(
  eng: BakeoffWebGl2GpuEngine,
  msg: Extract<CandidateDRequest, { type: 'stepFrame' }>,
) {
  eng.set_camera(msg.cam.centerLon, msg.cam.centerLat, msg.cam.zoom);
  const t0 = performance.now();
  eng.render_frame(t0, PAN_MAX_RTT_TILES, false, false);
  const cpuMs = performance.now() - t0;
  if (msg.waitGpuDone) eng.finish_gpu();
  const gpuDoneMs = performance.now() - t0;
  const rawTs = eng.last_gpu_timestamp_ms();
  const gpuTimestampMs = Number.isFinite(rawTs) ? rawTs : null;
  return { result: { cpuMs, gpuDoneMs, gpuTimestampMs } };
}

async function handleMessage(
  msg: CandidateDRequest,
): Promise<{ result: unknown; transfer?: Transferable[] }> {
  if (msg.type === 'init') return handleInit(msg);
  if (msg.type === 'dispose') {
    if (engine) {
      engine.dispose();
      engine.free();
      engine = null;
    }
    return { result: undefined };
  }
  if (!engine) throw new Error(`CandidateD worker received '${msg.type}' before init`);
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

self.onmessage = (ev: MessageEvent<CandidateDRequest>) => {
  const req = ev.data;
  opChain = opChain
    .then(() => handleMessage(req))
    .then(
      ({ result, transfer }) => {
        const resp: CandidateDResponse = { id: req.id, ok: true, result };
        self.postMessage(resp, transfer ?? []);
      },
      (err: unknown) => {
        const resp: CandidateDResponse = {
          id: req.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
        self.postMessage(resp);
      },
    );
};
