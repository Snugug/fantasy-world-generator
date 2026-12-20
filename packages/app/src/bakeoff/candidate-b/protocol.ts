import type { SdfGlyphAtlas } from '@fantasy-maps/tiles';
import type {
  BakeoffCamera,
  BakeoffFrameStats,
  BakeoffInitResult,
  BakeoffStyleId,
  BakeoffWorldConfig,
} from '../types.js';

export const GPU_MAP_MODE_READ = 0x0001;

export const DEFAULT_ASCII_CHARSET =
  " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

export interface MinimalGpuBuffer {
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

export interface MinimalGpuDevice {
  readonly queue: { onSubmittedWorkDone(): Promise<void> };
  readonly lost: Promise<{ reason?: string; message?: string }>;
  destroy(): void;
}

export interface MinimalGpuAdapter {
  readonly features: { has(feature: string): boolean };
  requestDevice(desc?: { requiredFeatures?: string[] }): Promise<MinimalGpuDevice>;
}

export interface MinimalGpuNamespace {
  requestAdapter(opts?: { powerPreference?: string }): Promise<MinimalGpuAdapter | null>;
  getPreferredCanvasFormat(): string;
}

export type CandidateBRequest =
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

export type CandidateBResponse =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: string };

export type CandidateBResultMap = {
  init: BakeoffInitResult;
  setStyle: void;
  setCamera: void;
  waitForSettled: { settleMs: number; frameCount: number };
  stepFrame: { cpuMs: number; gpuDoneMs: number };
  captureRgba: { width: number; height: number; rgba: Uint8Array };
  getStats: BakeoffFrameStats;
  dispose: void;
};

/**
 * Packs `SdfGlyphAtlas` metrics into the exact flat `Float32Array` consumed by Rust's
 * `GlyphMetricsTable::from_packed_f32`:
 * `[baseFontSize, atlasPad, (codepoint, u0, v0, u1, v1, width, height, xoff, yoff, xadvance)*]`.
 */
export function packGlyphMetrics(atlas: SdfGlyphAtlas): Float32Array {
  const entries = Object.entries(atlas.glyphs);
  const out = new Float32Array(2 + entries.length * 10);
  out[0] = atlas.baseFontSize;
  out[1] = atlas.buffer ?? 12;
  let off = 2;
  for (const [ch, g] of entries) {
    out[off++] = ch.codePointAt(0) ?? 0;
    out[off++] = g.u0;
    out[off++] = g.v0;
    out[off++] = g.u1;
    out[off++] = g.v1;
    out[off++] = g.width;
    out[off++] = g.height;
    out[off++] = g.glyphLeft;
    out[off++] = g.glyphTop;
    out[off++] = g.glyphAdvance;
  }
  return out;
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
    const srcStart = y * bytesPerRow;
    out.set(src.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }
  return out;
}

/** Acquires a WebGPU device with optional `float32-filterable` support and preferred format. */
export async function requestWebGpuDevice(): Promise<{
  device: MinimalGpuDevice;
  preferredFormat: string;
  float32Filterable: boolean;
}> {
  const gpu = (navigator as unknown as { gpu?: MinimalGpuNamespace }).gpu;
  if (!gpu) throw new Error('WebGPU is not available (navigator.gpu is undefined)');
  const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU requestAdapter() returned null');
  const float32Filterable = adapter.features.has('float32-filterable');
  const device = await adapter.requestDevice(
    float32Filterable ? { requiredFeatures: ['float32-filterable'] } : undefined,
  );
  return { device, preferredFormat: gpu.getPreferredCanvasFormat(), float32Filterable };
}
