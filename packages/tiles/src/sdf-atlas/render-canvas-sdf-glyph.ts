/**
 * Canvas 2D signed-distance-field (SDF) glyph renderer.
 *
 * Rasterizes one character onto a reusable 2D canvas and runs a separable 2D
 * squared Euclidean distance transform (Felzenszwalb-Huttenlocher parabolic
 * lower envelope) over the outer and inner alpha masks to produce an 8-bit SDF
 * sprite with tight ink metrics for the WebGL2 symbol shader.
 */

const DIST_INF = 1e10;

export interface CanvasSdfConfig {
  fontSize: number;
  fontFamily: string;
  fontWeight: string;
  buffer: number;
  radius: number;
  cutoff: number;
}

export interface RenderedSdfGlyph {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  glyphWidth: number;
  glyphHeight: number;
  glyphTop: number;
  glyphLeft: number;
  glyphAdvance: number;
}

interface EdtScratch {
  outer: Float64Array;
  inner: Float64Array;
  f: Float64Array;
  z: Float64Array;
  v: Uint16Array;
}

/** 1D squared Euclidean distance transform via parabolic lower envelope (Felzenszwalb & Huttenlocher). */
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

/** Separable 2D squared EDT over a sub-rectangle `(x0, y0, w, h)` in a `rowStride`-wide buffer. */
function edt2d(grid: Float64Array, x0: number, y0: number, w: number, h: number, rowStride: number, s: EdtScratch): void {
  for (let x = x0; x < x0 + w; x++) edt1d(grid, y0 * rowStride + x, rowStride, h, s.f, s.v, s.z);
  for (let y = y0; y < y0 + h; y++) edt1d(grid, y * rowStride + x0, 1, w, s.f, s.v, s.z);
}

function createCanvas2d(size: number): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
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

/** Encodes rasterized canvas alpha into outer/inner squared-distance seeds for the 2D EDT. */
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
    edt2d(inner, pad0, pad0, Math.min(width - pad0, glyphWidth + 2), Math.min(height - pad0, glyphHeight + 2), width, this.scratch);
    const len = width * height;
    for (let i = 0; i < len; i++) {
      const signedDist = Math.sqrt(outer[i]!) - Math.sqrt(inner[i]!);
      data[i] = Math.round(255 - 255 * (signedDist / radius + cutoff));
    }
    return { data, width, height, glyphWidth, glyphHeight, glyphTop, glyphLeft, glyphAdvance };
  }
}
