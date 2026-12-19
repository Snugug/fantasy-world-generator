// `HighlightRingStyle`, `triangulateSimpleRing`, `extrudeClosedRingStroke`, `mapRendererSetHighlightRing`, `mapRendererDrawHighlightRing`.
import type { MapRenderer } from './map-renderer.js';

export interface HighlightRingStyle {
  fillColor?: [number, number, number, number];
  casingColor?: [number, number, number, number];
  lineColor?: [number, number, number, number];
  casingWidthPx?: number;
  lineWidthPx?: number;
}

const HIGHLIGHT_VERTEX_GLSL = `#version 300 es
layout(location = 0) in vec2 a_ndc;
void main() {
  gl_Position = vec4(a_ndc, 0.0, 1.0);
}
`;

const HIGHLIGHT_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform vec4 u_color;
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outAux;
void main() {
  outColor = u_color;
  outAux = vec4(0.0);
}
`;

function pointInTri2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): boolean {
  const c0 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const c1 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const c2 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return c0 >= -1e-9 && c1 >= -1e-9 && c2 >= -1e-9;
}

/** Triangulates a simple 2D polygon ring via ear-clipping (returning flat `[x0, y0, ...]` triangle vertices). */
export function triangulateSimpleRing(pts: ReadonlyArray<readonly [number, number]>): Float32Array {
  const n = pts.length;
  if (n < 3) return new Float32Array(0);

  let area2 = 0;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[(i + 1) % n]!;
    area2 += ax * by - bx * ay;
  }
  const ordered = area2 >= 0 ? pts.slice() : pts.slice().reverse();
  const indices: number[] = Array.from({ length: n }, (_, i) => i);
  const out: number[] = [];

  let guard = n * n + n;
  while (indices.length > 3 && guard-- > 0) {
    let clipped = false;
    const len = indices.length;
    for (let k = 0; k < len; k++) {
      const iPrev = indices[(k - 1 + len) % len]!;
      const iCurr = indices[k]!;
      const iNext = indices[(k + 1) % len]!;
      const [ax, ay] = ordered[iPrev]!;
      const [bx, by] = ordered[iCurr]!;
      const [cx, cy] = ordered[iNext]!;
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (cross <= 1e-10) continue;

      let containsOther = false;
      for (let m = 0; m < len; m++) {
        const idx = indices[m]!;
        if (idx === iPrev || idx === iCurr || idx === iNext) continue;
        const [px, py] = ordered[idx]!;
        if (pointInTri2D(px, py, ax, ay, bx, by, cx, cy)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      out.push(ax, ay, bx, by, cx, cy);
      indices.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }

  if (indices.length === 3) {
    const [ax, ay] = ordered[indices[0]!]!;
    const [bx, by] = ordered[indices[1]!]!;
    const [cx, cy] = ordered[indices[2]!]!;
    out.push(ax, ay, bx, by, cx, cy);
  } else if (out.length === 0) {
    const [ax, ay] = ordered[0]!;
    for (let i = 1; i + 1 < n; i++) {
      const [bx, by] = ordered[i]!;
      const [cx, cy] = ordered[i + 1]!;
      out.push(ax, ay, bx, by, cx, cy);
    }
  }

  return new Float32Array(out);
}

function computeMiterOffset(
  prev: readonly [number, number],
  curr: readonly [number, number],
  next: readonly [number, number],
  halfWidthPx: number,
  maxMiter: number,
): [number, number] {
  let d0x = curr[0] - prev[0];
  let d0y = curr[1] - prev[1];
  const len0 = Math.hypot(d0x, d0y) || 1;
  d0x /= len0;
  d0y /= len0;

  let d1x = next[0] - curr[0];
  let d1y = next[1] - curr[1];
  const len1 = Math.hypot(d1x, d1y) || 1;
  d1x /= len1;
  d1y /= len1;

  const n0x = -d0y;
  const n0y = d0x;
  let mx = n0x - d1y;
  let my = n0y + d1x;
  const mLen = Math.hypot(mx, my);
  if (mLen <= 1e-4) {
    return [n0x * halfWidthPx, n0y * halfWidthPx];
  }
  mx /= mLen;
  my /= mLen;
  const denom = Math.max(0.4, mx * n0x + my * n0y);
  const miterLen = Math.min(maxMiter, halfWidthPx / denom);
  return [mx * miterLen, my * miterLen];
}

function triangulateClosedQuadStrip(
  outer: ReadonlyArray<readonly [number, number]>,
  inner: ReadonlyArray<readonly [number, number]>,
): Float32Array {
  const n = outer.length;
  const out = new Float32Array(n * 12);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [ox0, oy0] = outer[i]!;
    const [ox1, oy1] = outer[j]!;
    const [ix0, iy0] = inner[i]!;
    const [ix1, iy1] = inner[j]!;
    out[k++] = ox0;
    out[k++] = oy0;
    out[k++] = ox1;
    out[k++] = oy1;
    out[k++] = ix1;
    out[k++] = iy1;
    out[k++] = ox0;
    out[k++] = oy0;
    out[k++] = ix1;
    out[k++] = iy1;
    out[k++] = ix0;
    out[k++] = iy0;
  }
  return out;
}

/** Extrudes a mitered closed-loop stroke quad strip in screen pixels into NDC triangles. */
export function extrudeClosedRingStroke(
  screenPts: ReadonlyArray<readonly [number, number]>,
  halfWidthPx: number,
  viewportW: number,
  viewportH: number,
): Float32Array {
  const n = screenPts.length;
  if (n < 3 || halfWidthPx <= 0 || viewportW <= 0 || viewportH <= 0) return new Float32Array(0);

  const outer: Array<[number, number]> = [];
  const inner: Array<[number, number]> = [];
  const maxMiter = halfWidthPx * 2.4;

  for (let i = 0; i < n; i++) {
    const curr = screenPts[i]!;
    const [ox, oy] = computeMiterOffset(
      screenPts[(i - 1 + n) % n]!,
      curr,
      screenPts[(i + 1) % n]!,
      halfWidthPx,
      maxMiter,
    );
    outer.push([((curr[0] + ox) * 2) / viewportW - 1, 1 - ((curr[1] + oy) * 2) / viewportH]);
    inner.push([((curr[0] - ox) * 2) / viewportW - 1, 1 - ((curr[1] - oy) * 2) / viewportH]);
  }
  return triangulateClosedQuadStrip(outer, inner);
}

/** `MapRenderer.setHighlightRing`. */
export function mapRendererSetHighlightRing(
  self: MapRenderer,
  ringLonLat: readonly number[] | null,
  style: HighlightRingStyle = {},
): void {
  self.highlightRing = ringLonLat && ringLonLat.length >= 6 ? Array.from(ringLonLat) : null;
  self.highlightStyle = style;
}

function projectRingToScreen(self: MapRenderer, ring: readonly number[]): Array<[number, number]> | null {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const [sx, sy] = self.camera.lonLatToScreen(ring[i]!, ring[i + 1]!);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
    pts.push([sx, sy]);
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-4) pts.pop();
  }
  return pts.length >= 3 ? pts : null;
}

function ensureHighlightGpuResources(self: MapRenderer, gl: WebGL2RenderingContext): boolean {
  if (!self.highlightProgram) {
    self.highlightProgram = self.getOrCompileProgram(
      '__highlight_ring',
      HIGHLIGHT_VERTEX_GLSL,
      HIGHLIGHT_FRAGMENT_GLSL,
      HIGHLIGHT_VERTEX_GLSL,
      HIGHLIGHT_FRAGMENT_GLSL,
    ).program;
  }
  if (!self.highlightVao) self.highlightVao = gl.createVertexArray();
  if (!self.highlightVbo) self.highlightVbo = gl.createBuffer();
  return Boolean(self.highlightProgram && self.highlightVao && self.highlightVbo);
}

function drawHighlightTriangles(
  gl: WebGL2RenderingContext,
  colorLoc: WebGLUniformLocation | null,
  verts: Float32Array,
  color: readonly [number, number, number, number],
): void {
  if (verts.length < 6 || color[3] <= 0) return;
  gl.uniform4f(colorLoc, color[0], color[1], color[2], color[3]);
  gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
  gl.drawArrays(gl.TRIANGLES, 0, verts.length >> 1);
}

/** `MapRenderer.drawHighlightRing`. */
export function mapRendererDrawHighlightRing(self: MapRenderer, gl: WebGL2RenderingContext): void {
  const ring = self.highlightRing;
  const w = self.camera.widthPx;
  const h = self.camera.heightPx;
  if (!ring || ring.length < 6 || w <= 0 || h <= 0) return;

  const pts = projectRingToScreen(self, ring);
  if (!pts || !ensureHighlightGpuResources(self, gl)) return;

  gl.disable?.(gl.SCISSOR_TEST ?? 0x0c11);
  self.applyStencilMode('none');
  gl.useProgram(self.highlightProgram);
  const colorLoc = self.getUniformLocationCached(self.highlightProgram!, 'u_color');
  gl.bindVertexArray(self.highlightVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, self.highlightVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

  const ndcPts: Array<[number, number]> = pts.map(([sx, sy]) => [
    (sx * 2) / w - 1,
    1 - (sy * 2) / h,
  ]);
  const fill = self.highlightStyle.fillColor ?? [0.831, 0.706, 0.459, 0.12];
  drawHighlightTriangles(gl, colorLoc, triangulateSimpleRing(ndcPts), fill);

  const casingW = self.highlightStyle.casingWidthPx ?? 5.0;
  const casingColor = self.highlightStyle.casingColor ?? [0.071, 0.086, 0.114, 0.85];
  drawHighlightTriangles(gl, colorLoc, extrudeClosedRingStroke(pts, casingW * 0.5, w, h), casingColor);

  const lineW = self.highlightStyle.lineWidthPx ?? 3.0;
  const lineColor = self.highlightStyle.lineColor ?? [0.88, 0.75, 0.48, 0.98];
  drawHighlightTriangles(gl, colorLoc, extrudeClosedRingStroke(pts, lineW * 0.5, w, h), lineColor);

  gl.bindVertexArray(null);
}
