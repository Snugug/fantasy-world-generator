import { clampLat } from '@fantasy-maps/core';
import { buildSdfGlyphAtlas } from '@fantasy-maps/tiles';
import { encodeJsb } from '@fantasy-maps/worldgen';
import initWasm, {
  WorldHandle,
  initThreadPool,
  type InitOutput,
} from '../../../../worldgen/wasm/fmg_wasm.js';
import {
  framebufferSize,
  tileKeyStr,
  visibleTiles,
  type CameraViewState,
  type TileKey,
} from './camera.js';
import type { ClippedSegmentsBundleJs, TerrainGpuTablesJs } from './compute-tile.js';
import type { CandidateAWorkerRequest, CandidateAWorkerResponse } from './protocol.js';
import { CandidateAGpuRenderer } from './renderer.js';
import { packGlyphMetricsF32 } from './uniforms.js';

let wasmOutput: InitOutput | null = null;
let poolPromise: Promise<void> | null = null;
let worldHandle: WorldHandle | null = null;
let renderer: CandidateAGpuRenderer | null = null;
let camera: CameraViewState = {
  centerLon: 0,
  centerLat: 0,
  zoom: 5,
  widthCssPx: 1280,
  heightCssPx: 720,
  dpr: 1,
  planetRadiusMeters: 6_371_000,
};

let pendingQueue: TileKey[] = [];
let pendingKeys = new Set<string>();
let pumpTimer: ReturnType<typeof setTimeout> | null = null;

function post(msg: CandidateAWorkerResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    (self as unknown as Worker).postMessage(msg, transfer);
  } else {
    (self as unknown as Worker).postMessage(msg);
  }
}

async function ensureWasmReady(): Promise<void> {
  if (!wasmOutput) {
    wasmOutput = await initWasm();
  }
  if (!poolPromise) {
    const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
    if (isolated !== false) {
      const threads = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4));
      poolPromise = initThreadPool(threads) as Promise<void>;
    } else {
      poolPromise = Promise.resolve();
    }
  }
}

function clearPendingQueue(): void {
  pendingQueue = [];
  pendingKeys.clear();
  if (pumpTimer !== null) {
    clearTimeout(pumpTimer);
    pumpTimer = null;
  }
}

function compileTileFromWasm(z: number, x: number, y: number): ClippedSegmentsBundleJs {
  if (!worldHandle) throw new Error('WorldHandle not initialized');
  return worldHandle.bakeoff_compile_clipped_segments(z, x, y) as ClippedSegmentsBundleJs;
}

function enqueueMissingTiles(missing: ReadonlyArray<TileKey>): void {
  const targetZ = Math.min(20, Math.max(0, Math.floor(camera.zoom)));
  for (const coord of missing) {
    if (coord.z !== targetZ) continue;
    const key = tileKeyStr(coord);
    if (pendingKeys.has(key) || renderer?.hasTile(coord)) continue;
    pendingKeys.add(key);
    pendingQueue.push(coord);
  }
  scheduleBackgroundPump();
}

function scheduleBackgroundPump(): void {
  if (pumpTimer !== null || pendingQueue.length === 0) return;
  pumpTimer = setTimeout(() => {
    pumpTimer = null;
    if (!renderer || !worldHandle || pendingQueue.length === 0) return;
    const targetZ = Math.min(20, Math.max(0, Math.floor(camera.zoom)));
    while (pendingQueue.length > 0) {
      const next = pendingQueue.shift()!;
      const key = tileKeyStr(next);
      pendingKeys.delete(key);
      if (next.z !== targetZ || renderer.hasTile(next)) continue;
      renderer.compileAndCacheTile(next, compileTileFromWasm);
      break;
    }
    if (pendingQueue.length > 0) scheduleBackgroundPump();
  }, 0);
}

async function handleInit(req: Extract<CandidateAWorkerRequest, { type: 'init' }>): Promise<void> {
  clearPendingQueue();
  renderer?.dispose();
  renderer = null;
  worldHandle?.free();
  worldHandle = null;

  await ensureWasmReady();
  const dpr = Math.max(1, req.dpr);
  camera = {
    centerLon: 0,
    centerLat: 0,
    zoom: 5,
    widthCssPx: req.widthCssPx,
    heightCssPx: req.heightCssPx,
    dpr,
    planetRadiusMeters: 6_371_000,
  };
  const { width: fbW, height: fbH } = framebufferSize(camera);
  req.canvas.width = fbW;
  req.canvas.height = fbH;

  const t0 = performance.now();
  const paramsBytes = encodeJsb({
    worldSeed: req.world.seed,
    template: req.world.templateId,
    targetCellCount: req.world.targetCellCount,
  });
  const handle = WorldHandle.generate_mesh(paramsBytes);
  const atlas = buildSdfGlyphAtlas();
  const packedMetrics = packGlyphMetricsF32(atlas);
  await poolPromise;
  handle.finish_generate();
  const meta = handle.bakeoff_init_slice_cache(packedMetrics);
  const tables = handle.bakeoff_export_terrain_gpu_tables() as TerrainGpuTablesJs;
  const worldGenMs = performance.now() - t0;

  worldHandle = handle;
  camera.planetRadiusMeters = tables.planetRadiusMeters;

  const gpuRenderer = await CandidateAGpuRenderer.create(req.canvas, fbW, fbH, req.styleId);
  await gpuRenderer.uploadWorldResources(tables, atlas);
  renderer = gpuRenderer;

  post({
    type: 'initOk',
    requestId: req.requestId,
    result: {
      worldGenMs,
      capital: { lon: meta[0] ?? 0, lat: meta[1] ?? 0 },
    },
  });
}

async function handleWaitForSettled(requestId: number): Promise<void> {
  if (!renderer || !worldHandle) throw new Error('waitForSettled called before init');
  clearPendingQueue();
  const t0 = performance.now();
  let frameCount = 0;

  const visible = visibleTiles(camera, 20);
  for (const coord of visible) {
    if (!renderer.hasTile(coord)) {
      renderer.compileAndCacheTile(coord, compileTileFromWasm);
    }
  }
  renderer.renderFrame(camera, 0);
  frameCount++;
  await renderer.waitGpuDone();

  post({ type: 'settled', requestId, settleMs: performance.now() - t0, frameCount });
}

async function handleStepFrame(req: Extract<CandidateAWorkerRequest, { type: 'stepFrame' }>): Promise<void> {
  if (!renderer) throw new Error('stepFrame called before init');
  camera.centerLon = req.cam.centerLon;
  camera.centerLat = clampLat(req.cam.centerLat);
  camera.zoom = req.cam.zoom;

  const t0 = performance.now();
  const { missing } = renderer.renderFrame(camera, performance.now());
  const cpuMs = performance.now() - t0;
  if (req.waitGpuDone) {
    await renderer.waitGpuDone();
  }
  const gpuDoneMs = performance.now() - t0;
  if (missing.length > 0) {
    enqueueMissingTiles(missing);
  }
  post({ type: 'frame', requestId: req.requestId, cpuMs, gpuDoneMs });
}

async function handleCaptureRgba(requestId: number): Promise<void> {
  if (!renderer) throw new Error('captureRgba called before init');
  const snap = await renderer.captureRgba(camera);
  post(
    { type: 'rgba', requestId, width: snap.width, height: snap.height, rgba: snap.rgba },
    [snap.rgba.buffer],
  );
}

function handleGetStats(requestId: number): void {
  const s = renderer?.getStatsSummary() ?? {
    cachedTiles: 0,
    drawCalls: 0,
    trackedGpuBytes: 0,
    tileSamples: [],
  };
  post({
    type: 'stats',
    requestId,
    stats: {
      pendingTiles: pendingQueue.length,
      cachedTiles: s.cachedTiles,
      drawCalls: s.drawCalls,
      wasmMemoryBytes: wasmOutput?.memory.buffer.byteLength ?? 0,
      trackedGpuBytes: s.trackedGpuBytes,
      tileSamples: s.tileSamples,
    },
  });
}

function handleDispose(requestId: number): void {
  clearPendingQueue();
  renderer?.dispose();
  renderer = null;
  worldHandle?.free();
  worldHandle = null;
  post({ type: 'ok', requestId });
}

async function dispatchRequest(req: CandidateAWorkerRequest): Promise<void> {
  try {
    switch (req.type) {
      case 'init':
        await handleInit(req);
        return;
      case 'setStyle':
        renderer?.setStyle(req.styleId);
        post({ type: 'ok', requestId: req.requestId });
        return;
      case 'setCamera':
        camera.centerLon = req.cam.centerLon;
        camera.centerLat = clampLat(req.cam.centerLat);
        camera.zoom = req.cam.zoom;
        post({ type: 'ok', requestId: req.requestId });
        return;
      case 'waitForSettled':
        await handleWaitForSettled(req.requestId);
        return;
      case 'stepFrame':
        await handleStepFrame(req);
        return;
      case 'captureRgba':
        await handleCaptureRgba(req.requestId);
        return;
      case 'getStats':
        handleGetStats(req.requestId);
        return;
      case 'dispose':
        handleDispose(req.requestId);
        return;
    }
  } catch (err) {
    post({
      type: 'error',
      requestId: req.requestId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

self.addEventListener('message', (ev: MessageEvent<CandidateAWorkerRequest>) => {
  void dispatchRequest(ev.data);
});
