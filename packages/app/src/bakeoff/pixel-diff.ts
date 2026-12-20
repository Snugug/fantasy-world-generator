import type { PixelDiffResult } from './types.js';

/** Nearest-rank percentile (`p` in `[0, 100]`); returns `0` for an empty sample array. */
export function percentile(values: ReadonlyArray<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const clamped = Math.max(0, Math.min(100, p));
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((clamped / 100) * sorted.length) - 1),
  );
  return sorted[idx]!;
}

/** Computes per-pixel RGBA8 diff statistics and a 10x-amplified RGB diff image (alpha = 255). */
export function computePixelDiff(
  a: Uint8Array,
  b: Uint8Array,
  width: number,
  height: number,
): PixelDiffResult {
  const totalPixels = Math.max(0, width * height);
  const expectedBytes = totalPixels * 4;
  if (a.length !== expectedBytes || b.length !== expectedBytes) {
    throw new Error(
      `computePixelDiff buffer size mismatch: expected ${expectedBytes} bytes (${width}x${height}x4), got a=${a.length}, b=${b.length}`,
    );
  }

  const diffRgba = new Uint8Array(expectedBytes);
  let diffGt0Count = 0;
  let diffGt2Count = 0;
  let maxChannelDelta = 0;
  let sumAbsDelta = 0;

  for (let p = 0; p < totalPixels; p++) {
    const o = p * 4;
    const dr = Math.abs(a[o]! - b[o]!);
    const dg = Math.abs(a[o + 1]! - b[o + 1]!);
    const db = Math.abs(a[o + 2]! - b[o + 2]!);
    const da = Math.abs(a[o + 3]! - b[o + 3]!);

    const maxPx = Math.max(dr, dg, db, da);
    if (maxPx > 0) diffGt0Count++;
    if (maxPx > 2) diffGt2Count++;
    if (maxPx > maxChannelDelta) maxChannelDelta = maxPx;
    sumAbsDelta += dr + dg + db + da;

    diffRgba[o] = Math.min(255, dr * 10);
    diffRgba[o + 1] = Math.min(255, dg * 10);
    diffRgba[o + 2] = Math.min(255, db * 10);
    diffRgba[o + 3] = 255;
  }

  const denom = totalPixels > 0 ? totalPixels : 1;
  return {
    totalPixels,
    diffGt0Count,
    diffGt2Count,
    diffGt0Pct: totalPixels > 0 ? (diffGt0Count / denom) * 100 : 0,
    diffGt2Pct: totalPixels > 0 ? (diffGt2Count / denom) * 100 : 0,
    maxChannelDelta,
    meanAbsDelta: totalPixels > 0 ? sumAbsDelta / (totalPixels * 4) : 0,
    diffRgba,
  };
}

/** Vertically flips an RGBA8 image buffer (e.g. WebGL bottom-up readPixels -> top-down). */
export function flipRgbaTopDown(raw: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(raw.length);
  const rowBytes = width * 4;
  for (let y = 0; y < height; y++) {
    const srcOff = (height - 1 - y) * rowBytes;
    out.set(raw.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
  }
  return out;
}

/** Encodes a top-down RGBA8 buffer to a `data:image/png;base64,...` URL using a browser Canvas 2D. */
export function rgbaToPngDataUrl(rgba: Uint8Array, width: number, height: number): string {
  if (typeof document === 'undefined') {
    throw new Error('rgbaToPngDataUrl requires a browser DOM environment');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Failed to acquire 2D canvas context for PNG export');
  const clamped = new Uint8ClampedArray(rgba.length);
  clamped.set(rgba);
  ctx.putImageData(new ImageData(clamped, width, height), 0, 0);
  return canvas.toDataURL('image/png');
}
