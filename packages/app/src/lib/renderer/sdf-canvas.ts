import type { RenderedSdfGlyph } from './sdf-markers.js';

export interface PackableBox {
  w: number;
  h: number;
  x?: number;
  y?: number;
}

interface SkylineSpan {
  x: number;
  y: number;
  w: number;
}

function spanCeiling(
  skyline: readonly SkylineSpan[],
  start: number,
  boxW: number,
  targetW: number,
): number {
  const originX = skyline[start]!.x;
  if (originX + boxW > targetW) return -1;
  let remaining = boxW;
  let maxY = 0;
  for (let i = start; i < skyline.length && remaining > 0; i++) {
    const seg = skyline[i]!;
    if (seg.y > maxY) maxY = seg.y;
    remaining -= seg.w;
  }
  return remaining > 0 ? -1 : maxY;
}

function raiseSkyline(skyline: SkylineSpan[], start: number, boxW: number, topY: number): void {
  const placeX = skyline[start]!.x;
  const endX = placeX + boxW;
  let end = start;
  while (end < skyline.length && skyline[end]!.x + skyline[end]!.w <= endX) end++;
  const inserted: SkylineSpan[] = [{ x: placeX, y: topY, w: boxW }];
  if (end < skyline.length && skyline[end]!.x < endX) {
    const tail = skyline[end]!;
    inserted.push({ x: endX, y: tail.y, w: tail.x + tail.w - endX });
    end++;
  }
  skyline.splice(start, end - start, ...inserted);
  for (let i = Math.max(0, start - 1); i + 1 < skyline.length; ) {
    if (skyline[i]!.y === skyline[i + 1]!.y) {
      skyline[i]!.w += skyline[i + 1]!.w;
      skyline.splice(i + 1, 1);
    } else {
      i++;
    }
  }
}

function chooseSkylineSlot(
  skyline: readonly SkylineSpan[],
  boxW: number,
  boxH: number,
  targetW: number,
): { index: number; y: number } {
  let bestIdx = 0;
  let bestY = Infinity;
  let bestTop = Infinity;
  for (let i = 0; i < skyline.length; i++) {
    const y = spanCeiling(skyline, i, boxW, targetW);
    if (y < 0) continue;
    const top = y + boxH;
    if (top < bestTop || (top === bestTop && y < bestY)) {
      bestTop = top;
      bestY = y;
      bestIdx = i;
    }
  }
  return { index: bestIdx, y: bestY };
}

/** Skyline rectangle packer: sets `x` and `y` in place and returns enclosing atlas dimensions. */
export function packGlyphBoxes<T extends PackableBox>(boxes: T[]): { width: number; height: number } {
  if (boxes.length === 0) return { width: 0, height: 0 };
  let totalArea = 0;
  let maxW = 0;
  for (const b of boxes) {
    totalArea += b.w * b.h;
    if (b.w > maxW) maxW = b.w;
  }
  const targetW = Math.max(Math.ceil(Math.sqrt(totalArea / 0.92)), maxW);
  const ordered = boxes.slice().sort((a, b) => b.h - a.h || b.w - a.w);
  const skyline: SkylineSpan[] = [{ x: 0, y: 0, w: targetW }];
  let width = 0;
  let height = 0;
  for (const box of ordered) {
    const slot = chooseSkylineSlot(skyline, box.w, box.h, targetW);
    const x = skyline[slot.index]!.x;
    box.x = x;
    box.y = slot.y;
    raiseSkyline(skyline, slot.index, box.w, slot.y + box.h);
    if (x + box.w > width) width = x + box.w;
    if (slot.y + box.h > height) height = slot.y + box.h;
  }
  return { width, height };
}

const DIST_INF = 1e10;

export interface CanvasSdfConfig {
  fontSize: number;
  fontFamily: string;
  fontWeight: string;
  buffer: number;
  radius: number;
  cutoff: number;
}

interface EdtScratch {
  outer: Float64Array;
  inner: Float64Array;
  f: Float64Array;
  z: Float64Array;
  v: Uint16Array;
}

function edt1d(
  grid: Float64Array,
  offset: number,
  stride: number,
  length: number,
  f: Float64Array,
  v: Uint16Array,
  z: Float64Array,
): void {
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  f[0] = grid[offset]!;
  let k = 0;
  for (let q = 1; q < length; q++) {
    const fq = grid[offset + q * stride]!;
    f[q] = fq;
    const q2 = q * q;
    let s = (fq - f[v[k]!]! + q2 - v[k]! * v[k]!) / (2 * (q - v[k]!));
    while (s <= z[k]!) {
      k--;
      const r = v[k]!;
      s = (fq - f[r]! + q2 - r * r) / (2 * (q - r));
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  for (let q = 0, j = 0; q < length; q++) {
    while (z[j + 1]! < q) j++;
    const r = v[j]!;
    const dq = q - r;
    grid[offset + q * stride] = f[r]! + dq * dq;
  }
}

function edt2d(
  grid: Float64Array,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rowStride: number,
  s: EdtScratch,
): void {
  for (let x = x0; x < x0 + w; x++) edt1d(grid, y0 * rowStride + x, rowStride, h, s.f, s.v, s.z);
  for (let y = y0; y < y0 + h; y++) edt1d(grid, y * rowStride + x0, 1, w, s.f, s.v, s.z);
}

function createCanvas2d(
  size: number,
): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(size, size);
    return canvas.getContext('2d', { willReadFrequently: true });
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    return canvas.getContext('2d', { willReadFrequently: true });
  }
  return null;
}

function seedDistanceGrids(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  buf: number,
  glyphW: number,
  glyphH: number,
  outer: Float64Array,
  inner: Float64Array,
): void {
  const total = width * height;
  outer.fill(DIST_INF, 0, total);
  inner.fill(0, 0, total);
  for (let y = 0; y < glyphH; y++) {
    for (let x = 0; x < glyphW; x++) {
      const a = rgba[(y * glyphW + x) * 4 + 3]! / 255;
      if (a === 0) continue;
      const idx = (y + buf) * width + x + buf;
      if (a === 1) {
        outer[idx] = 0;
        inner[idx] = DIST_INF;
      } else {
        const d = 0.5 - a;
        outer[idx] = d > 0 ? d * d : 0;
        inner[idx] = d < 0 ? d * d : 0;
      }
    }
  }
}

/** Reusable Canvas2D SDF glyph rasterizer for the map's label atlas. */
export class CanvasSdfRenderer {
  private readonly ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private readonly maxDim: number;
  private readonly cfg: CanvasSdfConfig;
  private readonly scratch: EdtScratch;

  constructor(cfg: CanvasSdfConfig) {
    this.cfg = cfg;
    const maxDim = cfg.fontSize + cfg.buffer * 4;
    const ctx = createCanvas2d(maxDim);
    if (!ctx) throw new Error('CanvasSdfRenderer requires OffscreenCanvas or document');
    ctx.font = `${cfg.fontWeight} ${cfg.fontSize}px ${cfg.fontFamily}`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#000';
    this.ctx = ctx;
    this.maxDim = maxDim;
    this.scratch = {
      outer: new Float64Array(maxDim * maxDim),
      inner: new Float64Array(maxDim * maxDim),
      f: new Float64Array(maxDim),
      z: new Float64Array(maxDim + 1),
      v: new Uint16Array(maxDim),
    };
  }

  draw(ch: string): RenderedSdfGlyph {
    const { buffer, radius, cutoff } = this.cfg;
    const m = this.ctx.measureText(ch);
    const glyphLeft = Math.floor(-m.actualBoundingBoxLeft);
    const right = Math.ceil(m.actualBoundingBoxRight);
    const glyphTop = Math.ceil(m.actualBoundingBoxAscent);
    const descent = Math.ceil(m.actualBoundingBoxDescent);
    const glyphWidth = Math.min(this.maxDim - 2 * buffer, Math.max(0, right - glyphLeft));
    const glyphHeight = Math.min(this.maxDim - 2 * buffer, Math.max(0, glyphTop + descent));
    const width = glyphWidth + 2 * buffer;
    const height = glyphHeight + 2 * buffer;
    const data = new Uint8ClampedArray(width * height);
    const glyphAdvance = Math.round(m.width);
    if (glyphWidth === 0 || glyphHeight === 0) {
      return { data, width, height, glyphWidth, glyphHeight, glyphTop, glyphLeft, glyphAdvance };
    }
    this.ctx.clearRect(0, 0, glyphWidth, glyphHeight);
    this.ctx.fillText(ch, -glyphLeft, glyphTop);
    const rgba = this.ctx.getImageData(0, 0, glyphWidth, glyphHeight).data;
    const { outer, inner } = this.scratch;
    seedDistanceGrids(rgba, width, height, buffer, glyphWidth, glyphHeight, outer, inner);
    edt2d(outer, 0, 0, width, height, width, this.scratch);
    const pad0 = Math.max(0, buffer - 1);
    edt2d(
      inner,
      pad0,
      pad0,
      Math.min(width - pad0, glyphWidth + 2),
      Math.min(height - pad0, glyphHeight + 2),
      width,
      this.scratch,
    );
    const len = width * height;
    for (let i = 0; i < len; i++) {
      const signedDist = Math.sqrt(outer[i]!) - Math.sqrt(inner[i]!);
      data[i] = Math.round(255 - 255 * (signedDist / radius + cutoff));
    }
    return { data, width, height, glyphWidth, glyphHeight, glyphTop, glyphLeft, glyphAdvance };
  }
}
