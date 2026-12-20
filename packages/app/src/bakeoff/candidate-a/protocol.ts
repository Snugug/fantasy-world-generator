import type {
  BakeoffCamera,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStepResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';

export const GPU_MAP_MODE_READ = 0x0001;

declare global {
  interface GPUBuffer {
    mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
    getMappedRange(offset?: number, size?: number): ArrayBuffer;
    unmap(): void;
    destroy(): void;
  }

  interface GPUDevice extends EventTarget {
    readonly queue: { onSubmittedWorkDone(): Promise<void> };
    readonly lost: Promise<{ reason?: string; message?: string }>;
    destroy(): void;
  }
}

interface MinimalGpuAdapter {
  readonly features: { has(feature: string): boolean };
  requestDevice(desc?: { requiredFeatures?: string[] }): Promise<GPUDevice>;
}

interface MinimalGpuNamespace {
  requestAdapter(opts?: { powerPreference?: string }): Promise<MinimalGpuAdapter | null>;
  getPreferredCanvasFormat(): string;
}

export type CandidateARequest =
  | {
      id: number;
      type: 'init';
      canvas: OffscreenCanvas;
      widthCssPx: number;
      heightCssPx: number;
      dpr: number;
      world: BakeoffWorldConfig;
      styleId: BakeoffStyleId;
    }
  | { id: number; type: 'setStyle'; styleId: BakeoffStyleId }
  | { id: number; type: 'setCamera'; cam: BakeoffCamera }
  | { id: number; type: 'waitForSettled' }
  | { id: number; type: 'stepFrame'; cam: BakeoffCamera; waitGpuDone: boolean }
  | { id: number; type: 'captureRgba' }
  | { id: number; type: 'getStats' }
  | { id: number; type: 'dispose' };

export type CandidateAResponse =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

export type CandidateAResultMap = {
  init: BakeoffInitResult;
  setStyle: void;
  setCamera: void;
  waitForSettled: { settleMs: number; frameCount: number };
  stepFrame: BakeoffStepResult;
  captureRgba: { width: number; height: number; rgba: Uint8Array };
  getStats: BakeoffFrameStats;
  dispose: void;
};

export interface AcquiredWebGpuDevice {
  device: GPUDevice;
  preferredFormat: string;
  float32Filterable: boolean;
  timestampQuery: boolean;
}

/**
 * Acquires a WebGPU device with `'timestamp-query'` and `'float32-filterable'` when supported,
 * and attaches an `uncapturederror` listener (zero hot-path `pushErrorScope`/`popErrorScope`).
 */
export async function requestWebGpuDevice(
  onUncapturedError?: (message: string) => void,
): Promise<AcquiredWebGpuDevice> {
  const gpu = (navigator as unknown as { gpu?: MinimalGpuNamespace }).gpu;
  if (!gpu) throw new Error('WebGPU is not available (navigator.gpu is undefined)');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU requestAdapter() returned null');

  const float32Filterable = adapter.features.has('float32-filterable');
  const timestampQuery = adapter.features.has('timestamp-query');
  const requiredFeatures: string[] = [];
  if (float32Filterable) requiredFeatures.push('float32-filterable');
  if (timestampQuery) requiredFeatures.push('timestamp-query');

  const device = await adapter.requestDevice(
    requiredFeatures.length > 0 ? { requiredFeatures } : undefined,
  );
  device.addEventListener('uncapturederror', (ev: Event) => {
    const err = (ev as Event & { error?: { message?: string } }).error;
    const msg = err?.message ?? 'unknown WebGPU error';
    if (onUncapturedError) onUncapturedError(msg);
    else console.error(`[candidate-a][uncapturederror] ${msg}`);
  });
  return {
    device,
    preferredFormat: gpu.getPreferredCanvasFormat(),
    float32Filterable,
    timestampQuery,
  };
}

/** Strips WebGPU's 256-byte-aligned row padding to produce tightly packed top-down `RGBA8`. */
export function stripRgbaRowPadding(
  src: Uint8Array,
  width: number,
  height: number,
  bytesPerRow: number,
): Uint8Array {
  const rowBytes = width * 4;
  const out = new Uint8Array(rowBytes * height);
  if (bytesPerRow === rowBytes) {
    out.set(src.subarray(0, out.length));
    return out;
  }
  for (let y = 0; y < height; y++) {
    const start = y * bytesPerRow;
    out.set(src.subarray(start, start + rowBytes), y * rowBytes);
  }
  return out;
}

/**
 * Computes total GPU execution time in milliseconds from the 6 resolved frame timestamps:
 * compute `[0, 1]`, scene `[2, 3]`, post-process `[4, 5]`. Returns `null` if timestamps are invalid.
 */
export function computeGpuTimestampMs(
  timestamps: BigUint64Array,
  hasCompute: boolean,
): number | null {
  if (timestamps.length < 6) return null;
  const delta = (a: bigint, b: bigint): bigint => (b >= a ? b - a : 0n);
  const computeNs = hasCompute ? delta(timestamps[0]!, timestamps[1]!) : 0n;
  const sceneNs = delta(timestamps[2]!, timestamps[3]!);
  const postNs = delta(timestamps[4]!, timestamps[5]!);
  const totalNs = computeNs + sceneNs + postNs;
  const ms = Number(totalNs) / 1e6;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
