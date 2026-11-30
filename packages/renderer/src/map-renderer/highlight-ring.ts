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
    const [px, py] = screenPts[(i - 1 + n) % n]!;
    const [cx, cy] = screenPts[i]!;
    const [nx, ny] = screenPts[(i + 1) % n]!;

    let d0x = cx - px;
    let d0y = cy - py;
    const len0 = Math.hypot(d0x, d0y) || 1;
    d0x /= len0;
    d0y /= len0;

    let d1x = nx - cx;
    let d1y = ny - cy;
    const len1 = Math.hypot(d1x, d1y) || 1;
    d1x /= len1;
    d1y /= len1;

    const n0x = -d0y;
    const n0y = d0x;
    const n1x = -d1y;
    const n1y = d1x;

    let mx = n0x + n1x;
    let my = n0y + n1y;
    const mLen = Math.hypot(mx, my);
    let ox = n0x * halfWidthPx;
    let oy = n0y * halfWidthPx;
    if (mLen > 1e-4) {
      mx /= mLen;
      my /= mLen;
      const denom = Math.max(0.4, mx * n0x + my * n0y);
      const miterLen = Math.min(maxMiter, halfWidthPx / denom);
      ox = mx * miterLen;
      oy = my * miterLen;
    }

    outer.push([((cx + ox) * 2) / viewportW - 1, 1 - ((cy + oy) * 2) / viewportH]);
    inner.push([((cx - ox) * 2) / viewportW - 1, 1 - ((cy - oy) * 2) / viewportH]);
  }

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

/** `MapRenderer.setHighlightRing`. */
export function mapRendererSetHighlightRing(
  self: MapRenderer,
  ringLonLat: readonly number[] | null,
  style: HighlightRingStyle = {},
): void {
  self.highlightRing = ringLonLat && ringLonLat.length >= 6 ? Array.from(ringLonLat) : null;
  self.highlightStyle = style;
}

/** `MapRenderer.drawHighlightRing`. */
export function mapRendererDrawHighlightRing(self: MapRenderer, gl: WebGL2RenderingContext): void {
  const ring = self.highlightRing;
  if (!ring || ring.length < 6) return;

  const w = self.camera.widthPx;
  const h = self.camera.heightPx;
  if (w <= 0 || h <= 0) return;

  const pts: Array<[number, number]> = [];
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const [sx, sy] = self.camera.lonLatToScreen(ring[i]!, ring[i + 1]!);
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
    pts.push([sx, sy]);
  }
  if (pts.length >= 2) {
    const first = pts[0]!;
    const last = pts[pts.length - 1]!;
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-4) pts.pop();
  }
  if (pts.length < 3) return;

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
  if (!self.highlightProgram || !self.highlightVao || !self.highlightVbo) return;

  gl.disable?.(gl.SCISSOR_TEST ?? 0x0c11);
  self.applyStencilMode('none');
  gl.useProgram(self.highlightProgram);
  const colorLoc = self.getUniformLocationCached(self.highlightProgram, 'u_color');
  gl.bindVertexArray(self.highlightVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, self.highlightVbo);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

  const ndcPts: Array<[number, number]> = pts.map(([sx, sy]) => [
    (sx * 2) / w - 1,
    1 - (sy * 2) / h,
  ]);
  const fillVerts = triangulateSimpleRing(ndcPts);
  const fill = self.highlightStyle.fillColor ?? [0.831, 0.706, 0.459, 0.12];
  if (fillVerts.length >= 6 && fill[3] > 0) {
    gl.uniform4f(colorLoc, fill[0], fill[1], fill[2], fill[3]);
    gl.bufferData(gl.ARRAY_BUFFER, fillVerts, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, fillVerts.length >> 1);
  }

  const casingW = self.highlightStyle.casingWidthPx ?? 5.0;
  const casingColor = self.highlightStyle.casingColor ?? [0.071, 0.086, 0.114, 0.85];
  const casingVerts = extrudeClosedRingStroke(pts, casingW * 0.5, w, h);
  if (casingVerts.length >= 6 && casingColor[3] > 0) {
    gl.uniform4f(colorLoc, casingColor[0], casingColor[1], casingColor[2], casingColor[3]);
    gl.bufferData(gl.ARRAY_BUFFER, casingVerts, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, casingVerts.length >> 1);
  }

  const lineW = self.highlightStyle.lineWidthPx ?? 3.0;
  const lineColor = self.highlightStyle.lineColor ?? [0.88, 0.75, 0.48, 0.98];
  const lineVerts = extrudeClosedRingStroke(pts, lineW * 0.5, w, h);
  if (lineVerts.length >= 6 && lineColor[3] > 0) {
    gl.uniform4f(colorLoc, lineColor[0], lineColor[1], lineColor[2], lineColor[3]);
    gl.bufferData(gl.ARRAY_BUFFER, lineVerts, gl.DYNAMIC_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, lineVerts.length >> 1);
  }

  gl.bindVertexArray(null);
}
