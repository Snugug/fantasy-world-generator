import { wasmThreadBudget } from '../worker/wasm-thread-budget.js';
import {
  buildBakeoffGlyphAtlas,
  DEFAULT_ASCII_CHARSET,
  packBakeoffGlyphMetrics,
} from './atlas.js';
import { percentile } from './pixel-diff.js';
import type {
  BakeoffFrameStats,
  BakeoffRunMetrics,
  BakeoffScenarioResult,
  CapitalDivergenceWarning,
  GpuProbeInfo,
  LongTaskSummary,
  MemorySnapshot,
  PhaseTimingSummary,
  ThreadBudgetInfo,
  TileTimingSample,
  TileTimingSummary,
} from './types.js';

export { buildBakeoffGlyphAtlas, DEFAULT_ASCII_CHARSET, packBakeoffGlyphMetrics };

interface PerformanceWithMemory extends Performance {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
}

interface NavigatorWithGpu extends Navigator {
  gpu?: {
    requestAdapter: (opts?: { powerPreference?: string }) => Promise<{
      info?: { vendor?: string; architecture?: string; device?: string; description?: string };
      isFallbackAdapter?: boolean;
      features?: { has: (name: string) => boolean };
    } | null>;
  };
}

/**
 * Shared Rayon thread cap for all bake-off engines (A, B, C, D) and Baseline's concurrent
 * tile-compilation pool cap: leaves 1 core free for main thread / GPU driver, clamped to `[1, 8]`.
 */
export function bakeoffRayonThreads(hardwareConcurrency?: number): number {
  const hc =
    arguments.length === 0
      ? typeof navigator !== 'undefined'
        ? navigator.hardwareConcurrency
        : undefined
      : hardwareConcurrency;
  return Math.max(1, Math.min(8, Math.floor((hc || 4) - 1)));
}

/** Computes the documented Rayon thread budget for contenders vs. Baseline's worker split. */
export function computeBakeoffThreadBudget(hardwareConcurrency?: number): ThreadBudgetInfo {
  const hc =
    arguments.length === 0
      ? typeof navigator !== 'undefined'
        ? navigator.hardwareConcurrency
        : undefined
      : hardwareConcurrency;
  const cap = bakeoffRayonThreads(hc);
  const b = wasmThreadBudget(hc);
  const effectiveTileWorkers = Math.max(1, Math.min(b.tileWorkers, Math.floor(cap / Math.max(1, b.tile))));
  const effectiveTilePoolThreads = effectiveTileWorkers * b.tile;
  return {
    bakeoffRayonThreads: cap,
    baselineWorldThreads: b.world,
    baselineTileWorkers: b.tileWorkers,
    baselineTileThreadsEach: b.tile,
    baselineEffectiveTileWorkers: effectiveTileWorkers,
    baselinePeakConcurrentThreads: Math.max(b.world, effectiveTilePoolThreads),
    baselineTotalPoolThreads: b.world + effectiveTilePoolThreads,
  };
}

/** Observes main-thread Long Tasks (`> 50 ms`) via `PerformanceObserver` when supported. */
export function startLongTaskMonitor(): { stop: () => LongTaskSummary } {
  const supported =
    typeof PerformanceObserver !== 'undefined' &&
    Array.isArray(PerformanceObserver.supportedEntryTypes) &&
    PerformanceObserver.supportedEntryTypes.includes('longtask');
  if (!supported) {
    return {
      stop: () => ({ supported: false, count: 0, totalMs: 0, blockingTimeMs: 0, maxMs: 0 }),
    };
  }
  const durations: number[] = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) durations.push(entry.duration);
  });
  observer.observe({ type: 'longtask', buffered: false });
  return {
    stop: () => {
      observer.disconnect();
      let totalMs = 0;
      let blockingTimeMs = 0;
      let maxMs = 0;
      for (const d of durations) {
        totalMs += d;
        blockingTimeMs += Math.max(0, d - 50);
        if (d > maxMs) maxMs = d;
      }
      return { supported: true, count: durations.length, totalMs, blockingTimeMs, maxMs };
    },
  };
}

/** Captures cross-worker JS+WASM memory via `measureUserAgentSpecificMemory()` plus engine stats. */
export async function measureMemorySnapshot(
  stats: BakeoffFrameStats,
  includeCrossWorkerGc = true,
): Promise<MemorySnapshot> {
  let jsWasmTotalBytes: number | null = null;
  const perf = performance as PerformanceWithMemory;
  if (includeCrossWorkerGc && typeof perf.measureUserAgentSpecificMemory === 'function') {
    try {
      const mem = await perf.measureUserAgentSpecificMemory();
      jsWasmTotalBytes = mem.bytes;
    } catch {
      jsWasmTotalBytes = null;
    }
  }
  return {
    jsWasmTotalBytes,
    wasmMemoryBytes: stats.wasmMemoryBytes,
    trackedGpuBytes: stats.trackedGpuBytes,
  };
}

function collectFinite(
  samples: ReadonlyArray<TileTimingSample>,
  pick: (s: TileTimingSample) => number | undefined,
): number[] {
  const out: number[] = [];
  for (const s of samples) {
    const v = pick(s);
    if (typeof v === 'number' && Number.isFinite(v)) out.push(v);
  }
  return out;
}

/** Summarizes tile latency buckets into p50/p95 metrics across total, queueWait, compile, cpuPrep, gpuCompute, upload. */
export function summarizeTiles(samples: ReadonlyArray<TileTimingSample>): TileTimingSummary {
  const totals = samples.map((s) => s.totalMs);
  const queueWaits = collectFinite(samples, (s) => s.queueWaitMs);
  const compiles = collectFinite(samples, (s) => s.compileMs);
  const cpuPreps = collectFinite(samples, (s) => s.cpuPrepMs);
  const gpuComputes = collectFinite(samples, (s) => s.gpuComputeMs);
  const uploads = collectFinite(samples, (s) => s.uploadMs);
  return {
    tileCount: samples.length,
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
    ...(queueWaits.length > 0
      ? { queueWaitP50Ms: percentile(queueWaits, 50), queueWaitP95Ms: percentile(queueWaits, 95) }
      : {}),
    ...(compiles.length > 0
      ? { compileP50Ms: percentile(compiles, 50), compileP95Ms: percentile(compiles, 95) }
      : {}),
    ...(cpuPreps.length > 0
      ? { cpuPrepP50Ms: percentile(cpuPreps, 50), cpuPrepP95Ms: percentile(cpuPreps, 95) }
      : {}),
    ...(gpuComputes.length > 0
      ? { gpuComputeP50Ms: percentile(gpuComputes, 50), gpuComputeP95Ms: percentile(gpuComputes, 95) }
      : {}),
    uploadP50Ms: percentile(uploads, 50),
    uploadP95Ms: percentile(uploads, 95),
  };
}

/** Builds a `PhaseTimingSummary` from per-frame CPU, GPU-done, optional GPU-timestamp, and wall times. */
export function summarizePhaseSamples(
  cpuMs: ReadonlyArray<number>,
  gpuDoneMs: ReadonlyArray<number>,
  gpuTimestampMs: ReadonlyArray<number>,
  wallMs: ReadonlyArray<number>,
): PhaseTimingSummary {
  let over16msCpuCount = 0;
  let over16msGpuCount = 0;
  let over16msWallCount = 0;
  for (let i = 0; i < cpuMs.length; i++) {
    if (cpuMs[i]! > 16.67) over16msCpuCount++;
    if (gpuDoneMs[i]! > 16.67) over16msGpuCount++;
    if (wallMs[i]! > 16.67) over16msWallCount++;
  }
  return {
    frames: cpuMs.length,
    cpuP50Ms: percentile(cpuMs, 50),
    cpuP95Ms: percentile(cpuMs, 95),
    cpuP99Ms: percentile(cpuMs, 99),
    gpuP50Ms: percentile(gpuDoneMs, 50),
    gpuP95Ms: percentile(gpuDoneMs, 95),
    gpuP99Ms: percentile(gpuDoneMs, 99),
    gpuTimestampP50Ms: gpuTimestampMs.length > 0 ? percentile(gpuTimestampMs, 50) : null,
    gpuTimestampP95Ms: gpuTimestampMs.length > 0 ? percentile(gpuTimestampMs, 95) : null,
    wallP50Ms: percentile(wallMs, 50),
    wallP95Ms: percentile(wallMs, 95),
    wallP99Ms: percentile(wallMs, 99),
    over16msCount: over16msCpuCount,
    over16msCpuCount,
    over16msGpuCount,
    over16msWallCount,
  };
}

/** Aggregates per-run metrics into a `BakeoffScenarioResult['summary']`. */
export function summarizeScenarioRuns(
  runs: ReadonlyArray<BakeoffRunMetrics>,
): BakeoffScenarioResult['summary'] {
  return {
    bootP50Ms: percentile(runs.map((r) => r.bootMs), 50),
    worldGenP50Ms: percentile(runs.map((r) => r.worldGenMs), 50),
    overviewFirstPaintP50Ms: percentile(runs.map((r) => r.overviewFirstPaintMs), 50),
    overviewFirstPaintP95Ms: percentile(runs.map((r) => r.overviewFirstPaintMs), 95),
    citySettleP50Ms: percentile(runs.map((r) => r.citySettleMs), 50),
    citySettleP95Ms: percentile(runs.map((r) => r.citySettleMs), 95),
    overviewTileP50Ms: percentile(runs.map((r) => r.overviewTiles.totalP50Ms), 50),
    cityTileP50Ms: percentile(runs.map((r) => r.cityTiles.totalP50Ms), 50),
    overviewPanCpuP50Ms: percentile(runs.map((r) => r.phases.overviewPan.cpuP50Ms), 50),
    zoomInCpuP50Ms: percentile(runs.map((r) => r.phases.zoomIn.cpuP50Ms), 50),
    cityPanCpuP50Ms: percentile(runs.map((r) => r.phases.cityPan.cpuP50Ms), 50),
    overviewPanWallP50Ms: percentile(runs.map((r) => r.phases.overviewPan.wallP50Ms), 50),
    zoomInWallP50Ms: percentile(runs.map((r) => r.phases.zoomIn.wallP50Ms), 50),
    cityPanWallP50Ms: percentile(runs.map((r) => r.phases.cityPan.wallP50Ms), 50),
    longTaskCountP50: percentile(runs.map((r) => r.longTasks.count), 50),
    longTaskTotalP50Ms: percentile(runs.map((r) => r.longTasks.totalMs), 50),
  };
}

/**
 * Checks whether any candidate's reported capital coordinates diverge from the reference
 * candidate (Baseline if present, otherwise first scenario for that world) by more than `thresholdDeg`.
 */
export function checkCapitalDivergence(
  scenarios: ReadonlyArray<BakeoffScenarioResult>,
  thresholdDeg = 1e-3,
): CapitalDivergenceWarning[] {
  const byWorld = new Map<string, Map<BakeoffScenarioResult['candidateId'], { lon: number; lat: number }>>();
  for (const sc of scenarios) {
    const cap = sc.runs[0]?.capital;
    if (!cap) continue;
    let map = byWorld.get(sc.world.id);
    if (!map) {
      map = new Map();
      byWorld.set(sc.world.id, map);
    }
    if (!map.has(sc.candidateId)) map.set(sc.candidateId, cap);
  }
  const warnings: CapitalDivergenceWarning[] = [];
  for (const [worldId, map] of byWorld.entries()) {
    const refCand = map.has('baseline') ? 'baseline' : map.keys().next().value;
    if (!refCand) continue;
    const refCap = map.get(refCand)!;
    for (const [cand, cap] of map.entries()) {
      if (cand === refCand) continue;
      const deltaLonDeg = Math.abs(cap.lon - refCap.lon);
      const deltaLatDeg = Math.abs(cap.lat - refCap.lat);
      const maxDeltaDeg = Math.max(deltaLonDeg, deltaLatDeg);
      if (maxDeltaDeg > thresholdDeg) {
        const w: CapitalDivergenceWarning = {
          worldId,
          referenceCandidate: refCand,
          referenceCapital: refCap,
          candidateId: cand,
          capital: cap,
          deltaLonDeg,
          deltaLatDeg,
          maxDeltaDeg,
        };
        warnings.push(w);
        console.warn(
          `[bakeoff] Capital mismatch on ${worldId}: ${cand} (${cap.lon.toFixed(5)}, ${cap.lat.toFixed(5)}) vs ${refCand} (${refCap.lon.toFixed(5)}, ${refCap.lat.toFixed(5)}) delta=${maxDeltaDeg.toFixed(5)} deg`,
        );
      }
    }
  }
  return warnings;
}

function probeWebGl2Info(): GpuProbeInfo['webgl2'] {
  const info: GpuProbeInfo['webgl2'] = {
    available: false,
    vendor: null,
    renderer: null,
    maxSamples: null,
    disjointTimerQuery: false,
  };
  if (typeof document === 'undefined') return info;
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2');
  if (!gl) return info;
  info.available = true;
  info.maxSamples = gl.getParameter(gl.MAX_SAMPLES) as number;
  info.disjointTimerQuery = gl.getExtension('EXT_disjoint_timer_query_webgl2') != null;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  info.vendor = ext
    ? (gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) as string)
    : (gl.getParameter(gl.VENDOR) as string);
  info.renderer = ext
    ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string)
    : (gl.getParameter(gl.RENDERER) as string);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return info;
}

async function probeWebGpuInfo(): Promise<GpuProbeInfo['webgpu']> {
  const info: GpuProbeInfo['webgpu'] = {
    available: false,
    adapterVendor: null,
    adapterArchitecture: null,
    adapterDevice: null,
    adapterDescription: null,
    isFallbackAdapter: null,
    float32Filterable: false,
    timestampQuery: false,
  };
  const gpu = typeof navigator !== 'undefined' ? (navigator as NavigatorWithGpu).gpu : undefined;
  if (!gpu) return info;
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return info;
    info.available = true;
    info.adapterVendor = adapter.info?.vendor ?? null;
    info.adapterArchitecture = adapter.info?.architecture ?? null;
    info.adapterDevice = adapter.info?.device ?? null;
    info.adapterDescription = adapter.info?.description ?? null;
    info.isFallbackAdapter = adapter.isFallbackAdapter ?? null;
    info.float32Filterable = adapter.features?.has('float32-filterable') ?? false;
    info.timestampQuery = adapter.features?.has('timestamp-query') ?? false;
  } catch {
    // Leave available = false.
  }
  return info;
}

/** Probes COOP/COEP isolation, thread budgets, hardware WebGL2 renderer, and WebGPU adapter capabilities. */
export async function probeGpu(): Promise<GpuProbeInfo> {
  const hc = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 0 : 0;
  return {
    crossOriginIsolated: typeof self !== 'undefined' && Boolean(self.crossOriginIsolated),
    hardwareConcurrency: hc,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    threadBudget: computeBakeoffThreadBudget(hc || undefined),
    webgl2: probeWebGl2Info(),
    webgpu: await probeWebGpuInfo(),
  };
}
