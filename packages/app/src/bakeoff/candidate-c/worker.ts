import { buildSdfGlyphAtlas, type SdfGlyphAtlas } from '@fantasy-maps/tiles';
import { encodeJsb, initWorldgen } from '@fantasy-maps/worldgen';
import { BakeoffWebGl2Engine } from '../../../../worldgen/wasm/fmg_wasm.js';
import { packGlyphMetrics, type CandidateCRequest, type CandidateCResponse } from './index.js';

let engine: BakeoffWebGl2Engine | null = null;
let cachedAtlas: { atlas: SdfGlyphAtlas; metrics: Float32Array } | null = null;

async function waitForSettled(eng: BakeoffWebGl2Engine): Promise<{ settleMs: number; frameCount: number }> {
  const t0 = performance.now();
  let frameCount = 1;
  let pending = eng.pump_and_render(t0, 0, false);
  let lastPump = t0;
  while (pending > 0) {
    if (performance.now() - t0 > 90_000) throw new Error('CandidateC waitForSettled timed out');
    await new Promise<void>((r) => setTimeout(r, 2));
    const now = performance.now();
    if (eng.ready_tiles() > 0 || eng.pending_tiles() === 0 || now - lastPump >= 16) {
      pending = eng.pump_and_render(now, 0, false);
      frameCount++;
      lastPump = now;
    }
  }
  eng.pump_and_render(performance.now(), 0, true);
  return { settleMs: performance.now() - t0, frameCount: frameCount + 1 };
}

async function handleInit(msg: Extract<CandidateCRequest, { type: 'init' }>) {
  const threads = Math.max(2, Math.min(8, Math.floor(navigator.hardwareConcurrency || 4)));
  await initWorldgen({ threads });
  if (!cachedAtlas) {
    const atlas = buildSdfGlyphAtlas();
    cachedAtlas = { atlas, metrics: packGlyphMetrics(atlas) };
  }
  const { atlas, metrics } = cachedAtlas;
  const paramsJsb = encodeJsb({ worldSeed: msg.world.seed, template: msg.world.templateId, targetCellCount: msg.world.targetCellCount });
  const t0 = performance.now();
  engine?.dispose();
  engine = new BakeoffWebGl2Engine(msg.canvas, msg.widthCssPx, msg.heightCssPx, msg.dpr, paramsJsb, metrics, atlas.alphaTexels, atlas.width, atlas.height, msg.styleId);
  const cap = engine.capital_coords();
  return { result: { worldGenMs: performance.now() - t0, capital: { lon: cap[0] ?? 0, lat: cap[1] ?? 0 } } };
}

async function handleMessage(msg: CandidateCRequest): Promise<{ result: unknown; transfer?: Transferable[] }> {
  if (msg.type === 'init') return handleInit(msg);
  if (!engine) throw new Error(`CandidateC worker received '${msg.type}' before init`);
  switch (msg.type) {
    case 'setStyle': engine.set_style(msg.styleId); return { result: undefined };
    case 'setCamera': engine.set_camera(msg.cam.centerLon, msg.cam.centerLat, msg.cam.zoom); return { result: undefined };
    case 'waitForSettled': return { result: await waitForSettled(engine) };
    case 'stepFrame': {
      engine.set_camera(msg.cam.centerLon, msg.cam.centerLat, msg.cam.zoom);
      const t0 = performance.now();
      engine.pump_and_render(t0, 4.0, false);
      const cpuMs = performance.now() - t0;
      if (msg.waitGpuDone) engine.finish_gpu();
      return { result: { cpuMs, gpuDoneMs: performance.now() - t0 } };
    }
    case 'captureRgba': {
      const rgba = engine.capture_rgba();
      const dims = engine.capture_dims();
      return { result: { width: dims[0] ?? 0, height: dims[1] ?? 0, rgba }, transfer: [rgba.buffer] };
    }
    case 'getStats': return { result: JSON.parse(engine.stats_json()) };
    case 'dispose': engine.dispose(); engine.free(); engine = null; return { result: undefined };
  }
}

self.onmessage = (ev: MessageEvent<CandidateCRequest>) => {
  const { id } = ev.data;
  void handleMessage(ev.data).then(
    ({ result, transfer }) => self.postMessage({ id, ok: true, result } satisfies CandidateCResponse, transfer ?? []),
    (err: unknown) => self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies CandidateCResponse),
  );
};
