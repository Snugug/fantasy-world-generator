import type {
  BakeoffFrameStats,
  GpuProbeInfo,
  LongTaskSummary,
  MemorySnapshot,
  TileSetSummary,
  TileTimingSample,
} from './types.js';
import { percentile } from './pixel-diff.js';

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

/** Summarizes tile compilation & upload latencies into p50/p95 metrics. */
export function summarizeTiles(samples: ReadonlyArray<TileTimingSample>): TileSetSummary {
  const totals = samples.map((s) => s.totalMs);
  const uploads = samples.map((s) => s.uploadMs);
  const gpuSamples = samples
    .filter((s) => s.gpuComputeMs !== undefined)
    .map((s) => s.gpuComputeMs!);
  const cpuSamples = samples
    .filter((s) => s.cpuPrepMs !== undefined)
    .map((s) => s.cpuPrepMs!);
  return {
    tileCount: samples.length,
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
    uploadP50Ms: percentile(uploads, 50),
    uploadP95Ms: percentile(uploads, 95),
    ...(gpuSamples.length > 0 ? { gpuComputeP50Ms: percentile(gpuSamples, 50) } : {}),
    ...(cpuSamples.length > 0 ? { cpuPrepP50Ms: percentile(cpuSamples, 50) } : {}),
  };
}

function probeWebGl2Info(): GpuProbeInfo['webgl2'] {
  const info: GpuProbeInfo['webgl2'] = {
    available: false,
    vendor: null,
    renderer: null,
    maxSamples: null,
  };
  if (typeof document === 'undefined') return info;
  const c = document.createElement('canvas');
  const gl = c.getContext('webgl2');
  if (!gl) return info;
  info.available = true;
  info.maxSamples = gl.getParameter(gl.MAX_SAMPLES) as number;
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
  } catch {
    // Leave available = false.
  }
  return info;
}

/** Probes COOP/COEP isolation, hardware WebGL2 renderer, and WebGPU adapter capabilities. */
export async function probeGpu(): Promise<GpuProbeInfo> {
  return {
    crossOriginIsolated: typeof self !== 'undefined' && Boolean(self.crossOriginIsolated),
    hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 0 : 0,
    devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    webgl2: probeWebGl2Info(),
    webgpu: await probeWebGpuInfo(),
  };
}
