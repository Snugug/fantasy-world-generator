import { describe, expect, it, vi } from 'vitest';
import {
  computeGpuTimestampMs,
  GPU_MAP_MODE_READ,
  requestWebGpuDevice,
  stripRgbaRowPadding,
} from '../src/bakeoff/candidate-a/protocol.js';
import { createCandidateAEngine } from '../src/bakeoff/candidate-a/index.js';

describe('Candidate A thin worker protocol helpers', () => {
  it('strips 256-byte-aligned row padding cleanly into tightly packed RGBA8', () => {
    const width = 3;
    const height = 2;
    const bytesPerRow = 256;
    const padded = new Uint8Array(bytesPerRow * height).fill(0xee);
    padded.set([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255], 0);
    padded.set([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255], bytesPerRow);

    const rgba = stripRgbaRowPadding(padded, width, height, bytesPerRow);
    expect(rgba.byteLength).toBe(width * height * 4);
    expect(Array.from(rgba)).toEqual([
      10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255,
      1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255,
    ]);
  });

  it('copies fast-path unpadded RGBA8 when bytesPerRow equals width * 4', () => {
    const src = new Uint8Array([9, 8, 7, 255, 6, 5, 4, 255]);
    const out = stripRgbaRowPadding(src, 2, 1, 8);
    expect(Array.from(out)).toEqual([9, 8, 7, 255, 6, 5, 4, 255]);
    expect(out.buffer).not.toBe(src.buffer);
  });

  it('computes hardware GPU timestamp durations in ms across compute + scene + post passes', () => {
    expect(GPU_MAP_MODE_READ).toBe(0x0001);
    expect(computeGpuTimestampMs(new BigUint64Array(4), true)).toBeNull();

    // compute = 0.5 ms, scene = 2.25 ms, post = 0.75 ms => 3.5 ms total
    const ts = new BigUint64Array([
      1_000_000n,
      1_500_000n,
      2_000_000n,
      4_250_000n,
      5_000_000n,
      5_750_000n,
    ]);
    expect(computeGpuTimestampMs(ts, true)).toBeCloseTo(3.5, 6);
    expect(computeGpuTimestampMs(ts, false)).toBeCloseTo(3.0, 6);
  });

  it('requests float32-filterable and timestamp-query features when supported and wires uncapturederror', async () => {
    const listeners = new Map<string, (ev: Event) => void>();
    const requestDevice = vi.fn().mockResolvedValue({
      addEventListener: (name: string, cb: (ev: Event) => void) => listeners.set(name, cb),
    });
    const fakeGpu = {
      requestAdapter: vi.fn().mockResolvedValue({
        features: new Set(['float32-filterable', 'timestamp-query']),
        requestDevice,
      }),
      getPreferredCanvasFormat: vi.fn().mockReturnValue('bgra8unorm'),
    };
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      value: { gpu: fakeGpu },
      configurable: true,
    });
    try {
      const seenErrors: string[] = [];
      const res = await requestWebGpuDevice((msg) => seenErrors.push(msg));
      expect(res.preferredFormat).toBe('bgra8unorm');
      expect(res.float32Filterable).toBe(true);
      expect(res.timestampQuery).toBe(true);
      expect(requestDevice).toHaveBeenCalledWith({
        requiredFeatures: ['float32-filterable', 'timestamp-query'],
      });
      const handler = listeners.get('uncapturederror');
      expect(handler).toBeTypeOf('function');
      handler?.({ error: { message: 'boom' } } as unknown as Event);
      expect(seenErrors).toEqual(['boom']);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNav,
        configurable: true,
      });
    }
  });

  it('creates Candidate A engine proxy with id "a"', () => {
    const engine = createCandidateAEngine();
    expect(engine.id).toBe('a');
  });
});
