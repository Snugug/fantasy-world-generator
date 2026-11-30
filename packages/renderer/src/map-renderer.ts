import type { GeoBounds, TileCoord } from '@fantasy-maps/core';
import { ViewportCamera } from './camera.js';
import {
  getDefaultShadersForPrimitive,
  POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL,
  POSTPROCESS_VERTEX_GLSL,
} from './default-shaders.js';
import { HtmlOverlayPass, type HtmlOverlayPlacement } from './html-overlay-pass.js';
import { compileGuardedProgram } from './shader-compiler.js';
import type { MapStyleSpec, ShaderDiagnostic, StencilMode, StyleLayerSpec } from './style-spec.js';
import { TileGpuCache, tileKey } from './tile-cache.js';

export interface RawIndexedBuffers {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface TileUploadData {
  coord: TileCoord;
  terrainField: Float32Array;
  polygons: Record<string, RawIndexedBuffers>;
  lines: Record<string, RawIndexedBuffers>;
  symbols: Record<string, RawIndexedBuffers>;
}

export interface GlyphAtlasUpload {
  width: number;
  height: number;
  alphaTexels: Uint8Array;
}

export interface DrawnSymbolBox {
  /** Anchor in tile-local 0..4096 coordinates. */
  anchorX: number;
  anchorY: number;
  /** Unscaled glyph/icon bounding box relative to anchor, CSS px (multiplied by shader zoomScale). */
  minOffX: number;
  minOffY: number;
  maxOffX: number;
  maxOffY: number;
  /** Raw shader symbol category (1..4 city text, 5 realm, 11..14 city icon, 20 ward, 21..28 landmark). */
  category: number;
}

export interface VisibleSymbolHit {
  /** Geographic coordinates of the drawn symbol's anchor. */
  lon: number;
  lat: number;
  /** Screen coordinates of the drawn symbol's anchor, CSS px. */
  anchorScreenX: number;
  anchorScreenY: number;
  /** Raw shader symbol category. */
  category: number;
  /** Clickable feature kind represented by this symbol. */
  kind: 'realm' | 'city' | 'ward' | 'landmark' | 'rural-site' | 'natural-landmark' | 'volcano';
  /** Style layer source that rendered this symbol. */
  source: string;
}

/**
 * Extracts per-label unscaled offset bounding boxes from a compiled symbol vertex buffer
 * (`[anchorX, anchorY, offX, offY, u, v, fontSize, haloWidth, priority, category]`, stride 10).
 * Only symbols that survived tile collision culling exist in the buffer, so hit-testing against
 * these boxes guarantees invisible/culled labels can never intercept clicks.
 */
export function extractSymbolBoxes(vertices: Float32Array): DrawnSymbolBox[] {
  const raw: DrawnSymbolBox[] = [];
  let cur: DrawnSymbolBox | null = null;
  const labeledCityAnchors = new Set<string>();
  for (let i = 0; i + 9 < vertices.length; i += 10) {
    const ax = vertices[i]!;
    const ay = vertices[i + 1]!;
    const ox = vertices[i + 2]!;
    const oy = vertices[i + 3]!;
    const cat = vertices[i + 9]!;
    if (cur && cur.anchorX === ax && cur.anchorY === ay && cur.category === cat) {
      if (ox < cur.minOffX) cur.minOffX = ox;
      if (ox > cur.maxOffX) cur.maxOffX = ox;
      if (oy < cur.minOffY) cur.minOffY = oy;
      if (oy > cur.maxOffY) cur.maxOffY = oy;
    } else {
      cur = {
        anchorX: ax,
        anchorY: ay,
        minOffX: ox,
        minOffY: oy,
        maxOffX: ox,
        maxOffY: oy,
        category: cat,
      };
      raw.push(cur);
      if (cat >= 0.5 && cat < 4.5) {
        labeledCityAnchors.add(`${ax},${ay}`);
      }
    }
  }
  // Drop bare city marker dots (cat 11..14) whose text label was collision-culled so only cities
  // with an actually visible label can be hovered/clicked.
  return raw.filter(
    (b) => !(b.category >= 10.5 && b.category < 14.5) || labeledCityAnchors.has(`${b.anchorX},${b.anchorY}`),
  );
}

const smoothstep01 = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface GpuMeshEntry {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
  symbolBoxes?: DrawnSymbolBox[];
}

interface GpuTileEntry {
  terrainTex: WebGLTexture;
  polygons: Map<string, GpuMeshEntry>;
  lines: Map<string, GpuMeshEntry>;
  symbols: Map<string, GpuMeshEntry>;
}

export interface HighlightRingStyle {
  fillColor?: [number, number, number, number];
  casingColor?: [number, number, number, number];
  lineColor?: [number, number, number, number];
  casingWidthPx?: number;
  lineWidthPx?: number;
}

export interface MapRendererOptions {
  initialStyle: MapStyleSpec;
  onRequestTile?: (coord: TileCoord) => void;
  onShaderDiagnostics?: (diagnostics: ShaderDiagnostic[]) => void;
}

const AUX_CLEAR_ZERO = new Float32Array([0, 0, 0, 0]);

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

export class MapRenderer {
  public readonly camera: ViewportCamera;
  private gl: WebGL2RenderingContext;
  private style: MapStyleSpec;
  private layerPrograms = new Map<string, WebGLProgram>();
  private postPrograms = new Map<string, WebGLProgram>();
  private programCache = new Map<
    string,
    { program: WebGLProgram; diagnostic: ShaderDiagnostic | null }
  >();
  private uniformLocCache = new WeakMap<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private dirtyUniforms = new WeakMap<WebGLProgram, Map<string, 1 | 2 | 3 | 4>>();
  private tileCache: TileGpuCache<GpuTileEntry>;
  private rawTileRetention = new Map<string, { tile: TileUploadData; pinned: boolean }>();
  private lastAtlas: GlyphAtlasUpload | null = null;
  private glyphAtlasTex: WebGLTexture | null = null;
  private unitQuadVao: WebGLVertexArrayObject | null = null;
  private unitQuadVbo: WebGLBuffer | null = null;
  private mrtFbo: WebGLFramebuffer | null = null;
  private mrtColorTex: WebGLTexture | null = null;
  private mrtAuxTex: WebGLTexture | null = null;
  private mrtDepthStencilRb: WebGLRenderbuffer | null = null;
  private pingPongFbo: WebGLFramebuffer | null = null;
  private pingPongColorTex: WebGLTexture | null = null;
  private mrtWidth = 0;
  private mrtHeight = 0;
  private pendingTiles = new Set<string>();
  private planetRadiusMeters = 6_371_000;
  private contextLost = false;
  private htmlOverlayPass: HtmlOverlayPass | null = null;
  private htmlFocusPlacement: HtmlOverlayPlacement | null = null;
  private highlightRing: number[] | null = null;
  private highlightStyle: HighlightRingStyle = {};
  private highlightProgram: WebGLProgram | null = null;
  private highlightVao: WebGLVertexArrayObject | null = null;
  private highlightVbo: WebGLBuffer | null = null;
  private readonly onContextLost: (e: Event) => void;
  private readonly onContextRestored: () => void;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: MapRendererOptions,
  ) {
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      stencil: true,
      premultipliedAlpha: false,
    });
    if (!gl) throw new Error('WebGL2 is required by @fantasy-maps/renderer');
    this.gl = gl;
    this.style = structuredClone(options.initialStyle);
    this.camera = new ViewportCamera({
      centerLon: 4,
      centerLat: 46,
      zoom: 5,
      widthPx: canvas.clientWidth || canvas.width || 800,
      heightPx: canvas.clientHeight || canvas.height || 600,
    });

    this.tileCache = new TileGpuCache<GpuTileEntry>(384, (k, entry) => {
      this.rawTileRetention.delete(k);
      this.disposeGpuTile(entry);
    });
    this.initSharedGpuResources();
    const diags = this.compileActiveStyle();
    options.onShaderDiagnostics?.(diags);

    this.onContextLost = (e: Event) => {
      e.preventDefault();
      this.contextLost = true;
      this.htmlOverlayPass?.onContextLost();
    };
    this.onContextRestored = () => {
      const retained = [...this.rawTileRetention.values()];
      this.rawTileRetention.clear();
      this.tileCache.clear();
      this.layerPrograms.clear();
      this.postPrograms.clear();
      this.programCache.clear();
      this.glyphAtlasTex = null;
      this.mrtFbo = null;
      this.mrtColorTex = null;
      this.mrtAuxTex = null;
      this.mrtDepthStencilRb = null;
      this.pingPongFbo = null;
      this.pingPongColorTex = null;
      this.mrtWidth = 0;
      this.mrtHeight = 0;
      this.highlightProgram = null;
      this.highlightVao = null;
      this.highlightVbo = null;
      this.contextLost = false;
      this.gl = this.canvas.getContext('webgl2', {
        antialias: true,
        stencil: true,
        premultipliedAlpha: false,
      })!;
      this.initSharedGpuResources();
      this.htmlOverlayPass?.onContextRestored(this.gl);
      const restoredDiags = this.compileActiveStyle();
      this.options.onShaderDiagnostics?.(restoredDiags);
      if (this.lastAtlas) this.uploadGlyphAtlas(this.lastAtlas);
      for (const { tile, pinned } of retained) {
        this.uploadTile(tile, { pinned });
      }
    };
    canvas.addEventListener('webglcontextlost', this.onContextLost);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private initSharedGpuResources(): void {
    const { gl } = this;
    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('OES_texture_float_linear');

    const quad = new Float32Array([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1]);
    this.unitQuadVao = gl.createVertexArray();
    this.unitQuadVbo = gl.createBuffer();
    gl.bindVertexArray(this.unitQuadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.unitQuadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.bindVertexArray(null);
  }

  private getOrCompileProgram(
    passId: string,
    vertexSrc: string,
    fragmentSrc: string,
    fallbackVertexSrc: string,
    fallbackFragmentSrc: string,
  ): { program: WebGLProgram; diagnostic: ShaderDiagnostic | null } {
    const cacheKey = `${vertexSrc}\0${fragmentSrc}\0${fallbackVertexSrc}\0${fallbackFragmentSrc}`;
    const cached = this.programCache.get(cacheKey);
    if (cached) {
      return {
        program: cached.program,
        diagnostic: cached.diagnostic ? { ...cached.diagnostic, passId } : null,
      };
    }
    const res = compileGuardedProgram(
      this.gl,
      passId,
      vertexSrc,
      fragmentSrc,
      fallbackVertexSrc,
      fallbackFragmentSrc,
    );
    this.programCache.set(cacheKey, { program: res.program, diagnostic: res.diagnostic });
    return { program: res.program, diagnostic: res.diagnostic };
  }

  private compileActiveStyle(): ShaderDiagnostic[] {
    this.layerPrograms.clear();
    this.postPrograms.clear();

    const diagnostics: ShaderDiagnostic[] = [];
    for (const layer of this.style.layers) {
      const defaults = getDefaultShadersForPrimitive(layer.primitive);
      const res = this.getOrCompileProgram(
        layer.id,
        layer.vertexShader ?? defaults.vertex,
        layer.fragmentShader ?? defaults.fragment,
        defaults.vertex,
        defaults.fragment,
      );
      this.layerPrograms.set(layer.id, res.program);
      if (res.diagnostic) diagnostics.push(res.diagnostic);
    }

    for (const pass of this.style.postProcess ?? []) {
      const res = this.getOrCompileProgram(
        pass.id,
        POSTPROCESS_VERTEX_GLSL,
        pass.fragmentShader,
        POSTPROCESS_VERTEX_GLSL,
        POSTPROCESS_PASSTHROUGH_FRAGMENT_GLSL,
      );
      this.postPrograms.set(pass.id, res.program);
      if (res.diagnostic) diagnostics.push(res.diagnostic);
    }

    return diagnostics;
  }

  getStyle(): MapStyleSpec {
    return structuredClone(this.style);
  }

  setStyle(nextStyle: MapStyleSpec): ShaderDiagnostic[] {
    this.style = structuredClone(nextStyle);
    const diagnostics = this.compileActiveStyle();
    this.options.onShaderDiagnostics?.(diagnostics);
    return diagnostics;
  }

  setPlanetRadiusMeters(radiusMeters: number): void {
    this.planetRadiusMeters = Math.max(100_000, radiusMeters);
  }

  /** Sets (or clears) a geographic ring `[lon0, lat0, ...]` drawn above streets/buildings and below labels. */
  setHighlightRing(ringLonLat: readonly number[] | null, style: HighlightRingStyle = {}): void {
    this.highlightRing = ringLonLat && ringLonLat.length >= 6 ? Array.from(ringLonLat) : null;
    this.highlightStyle = style;
  }

  private drawHighlightRing(gl: WebGL2RenderingContext): void {
    const ring = this.highlightRing;
    if (!ring || ring.length < 6) return;

    const w = this.camera.widthPx;
    const h = this.camera.heightPx;
    if (w <= 0 || h <= 0) return;

    const pts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < ring.length; i += 2) {
      const [sx, sy] = this.camera.lonLatToScreen(ring[i]!, ring[i + 1]!);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
      pts.push([sx, sy]);
    }
    if (pts.length >= 2) {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (Math.hypot(last[0] - first[0], last[1] - first[1]) < 1e-4) pts.pop();
    }
    if (pts.length < 3) return;

    if (!this.highlightProgram) {
      this.highlightProgram = this.getOrCompileProgram(
        '__highlight_ring',
        HIGHLIGHT_VERTEX_GLSL,
        HIGHLIGHT_FRAGMENT_GLSL,
        HIGHLIGHT_VERTEX_GLSL,
        HIGHLIGHT_FRAGMENT_GLSL,
      ).program;
    }
    if (!this.highlightVao) this.highlightVao = gl.createVertexArray();
    if (!this.highlightVbo) this.highlightVbo = gl.createBuffer();
    if (!this.highlightProgram || !this.highlightVao || !this.highlightVbo) return;

    gl.disable?.(gl.SCISSOR_TEST ?? 0x0c11);
    this.applyStencilMode('none');
    gl.useProgram(this.highlightProgram);
    const colorLoc = this.getUniformLocationCached(this.highlightProgram, 'u_color');
    gl.bindVertexArray(this.highlightVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.highlightVbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);

    const ndcPts: Array<[number, number]> = pts.map(([sx, sy]) => [
      (sx * 2) / w - 1,
      1 - (sy * 2) / h,
    ]);
    const fillVerts = triangulateSimpleRing(ndcPts);
    const fill = this.highlightStyle.fillColor ?? [0.831, 0.706, 0.459, 0.12];
    if (fillVerts.length >= 6 && fill[3] > 0) {
      gl.uniform4f(colorLoc, fill[0], fill[1], fill[2], fill[3]);
      gl.bufferData(gl.ARRAY_BUFFER, fillVerts, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, fillVerts.length >> 1);
    }

    const casingW = this.highlightStyle.casingWidthPx ?? 5.0;
    const casingColor = this.highlightStyle.casingColor ?? [0.071, 0.086, 0.114, 0.85];
    const casingVerts = extrudeClosedRingStroke(pts, casingW * 0.5, w, h);
    if (casingVerts.length >= 6 && casingColor[3] > 0) {
      gl.uniform4f(colorLoc, casingColor[0], casingColor[1], casingColor[2], casingColor[3]);
      gl.bufferData(gl.ARRAY_BUFFER, casingVerts, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, casingVerts.length >> 1);
    }

    const lineW = this.highlightStyle.lineWidthPx ?? 3.0;
    const lineColor = this.highlightStyle.lineColor ?? [0.88, 0.75, 0.48, 0.98];
    const lineVerts = extrudeClosedRingStroke(pts, lineW * 0.5, w, h);
    if (lineVerts.length >= 6 && lineColor[3] > 0) {
      gl.uniform4f(colorLoc, lineColor[0], lineColor[1], lineColor[2], lineColor[3]);
      gl.bufferData(gl.ARRAY_BUFFER, lineVerts, gl.DYNAMIC_DRAW);
      gl.drawArrays(gl.TRIANGLES, 0, lineVerts.length >> 1);
    }

    gl.bindVertexArray(null);
  }

  private getUniformLocationCached(
    prog: WebGLProgram,
    name: string,
  ): WebGLUniformLocation | null {
    let map = this.uniformLocCache.get(prog);
    if (!map) {
      map = new Map();
      this.uniformLocCache.set(prog, map);
    }
    if (map.has(name)) return map.get(name)!;
    const loc = this.gl.getUniformLocation(prog, name);
    map.set(name, loc);
    return loc;
  }

  hasFreshTile(coord: TileCoord): boolean {
    return this.tileCache.hasFresh(coord);
  }

  getCachedTileCoords(): TileCoord[] {
    return this.tileCache.coords();
  }

  /**
   * Patches lazy polygon, line, and/or symbol GPU buffers onto an already-cached tile without
   * discarding or re-uploading any other layer geometry. Returns `true` if the tile was cached.
   */
  patchTileLayers(
    coord: TileCoord,
    patch: {
      polygons?: Record<string, RawIndexedBuffers>;
      lines?: Record<string, RawIndexedBuffers>;
      symbols?: Record<string, RawIndexedBuffers>;
    },
  ): boolean {
    const entry = this.tileCache.peek(coord);
    if (!entry) return false;
    const key = tileKey(coord);
    const retained = this.rawTileRetention.get(key);
    if (retained) {
      if (patch.polygons) {
        for (const [src, raw] of Object.entries(patch.polygons)) {
          retained.tile.polygons[src] = raw;
        }
      }
      if (patch.lines) {
        for (const [src, raw] of Object.entries(patch.lines)) {
          retained.tile.lines[src] = raw;
        }
      }
      if (patch.symbols) {
        for (const [src, raw] of Object.entries(patch.symbols)) {
          retained.tile.symbols[src] = raw;
        }
      }
    }
    if (this.contextLost) return true;

    const { gl } = this;
    const upsertMap = (
      target: Map<string, GpuMeshEntry>,
      dict: Record<string, RawIndexedBuffers> | undefined,
      layout: ReadonlyArray<{ size: number; offsetBytes: number }>,
      strideBytes: number,
      isSymbol = false,
    ) => {
      if (!dict) return;
      for (const [source, raw] of Object.entries(dict)) {
        const prev = target.get(source);
        if (prev) {
          gl.deleteVertexArray(prev.vao);
          gl.deleteBuffer(prev.vbo);
          gl.deleteBuffer(prev.ibo);
          target.delete(source);
        }
        if (raw.indices.length === 0) continue;

        const vao = gl.createVertexArray()!;
        const vbo = gl.createBuffer()!;
        const ibo = gl.createBuffer()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, raw.vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, raw.indices, gl.STATIC_DRAW);
        layout.forEach((attr, loc) => {
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, attr.size, gl.FLOAT, false, strideBytes, attr.offsetBytes);
        });
        gl.bindVertexArray(null);
        target.set(source, {
          vao,
          vbo,
          ibo,
          indexCount: raw.indices.length,
          ...(isSymbol ? { symbolBoxes: extractSymbolBoxes(raw.vertices) } : {}),
        });
      }
    };

    upsertMap(
      entry.polygons,
      patch.polygons,
      [
        { size: 2, offsetBytes: 0 },
        { size: 4, offsetBytes: 8 },
      ],
      24,
    );
    upsertMap(
      entry.lines,
      patch.lines,
      [
        { size: 2, offsetBytes: 0 },
        { size: 2, offsetBytes: 8 },
        { size: 2, offsetBytes: 16 },
        { size: 4, offsetBytes: 24 },
      ],
      40,
    );
    upsertMap(
      entry.symbols,
      patch.symbols,
      [
        { size: 2, offsetBytes: 0 },
        { size: 2, offsetBytes: 8 },
        { size: 2, offsetBytes: 16 },
        { size: 4, offsetBytes: 24 },
      ],
      40,
      true,
    );

    return true;
  }

  /**
   * Attaches or replaces a single polygon layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Religions/Languages/Seismic Zones without rebuilding terrain or cities).
   */
  patchTilePolygon(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { polygons: { [source]: raw } });
  }

  /**
   * Attaches or replaces a single line layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Seismic Fault Lines).
   */
  patchTileLine(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { lines: { [source]: raw } });
  }

  /**
   * Attaches or replaces a single symbol layer VBO on an already-cached tile in place
   * (used for zero-cold-load lazy overlays like Volcanoes).
   */
  patchTileSymbol(coord: TileCoord, source: string, raw: RawIndexedBuffers): boolean {
    return this.patchTileLayers(coord, { symbols: { [source]: raw } });
  }

  pinTile(coord: TileCoord): void {
    this.tileCache.pin(coord);
    const k = tileKey(coord);
    const rec = this.rawTileRetention.get(k);
    if (rec) rec.pinned = true;
  }

  /**
   * Marks all cached tiles stale so they remain visible as seamless placeholders while
   * fresh tiles are requested and swapped in (eliminates black flashes on world updates).
   */
  invalidateTilesKeepVisuals(): void {
    this.pendingTiles.clear();
    this.tileCache.markAllStale();
  }

  /**
   * Marks only cached tiles intersecting `bounds` stale (ready for regional user edits).
   */
  invalidateRegionKeepVisuals(bounds: GeoBounds): TileCoord[] {
    const affected = this.tileCache.markRegionStale(bounds);
    for (const c of affected) {
      this.pendingTiles.delete(tileKey(c));
    }
    return affected;
  }

  /** Releases any stale placeholder tiles that were not replaced. */
  purgeStaleTiles(): void {
    this.tileCache.purgeStale();
  }

  cancelTile(coord: TileCoord): void {
    this.pendingTiles.delete(tileKey(coord));
  }

  setLayerVisibility(layerId: string, visible: boolean): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.visible = visible;
  }

  setLayerOpacity(layerId: string, opacity: number): void {
    const layer = this.style.layers.find((l) => l.id === layerId);
    if (layer) layer.opacity = Math.max(0, Math.min(1, opacity));
  }

  syncHtmlFocusOverlay(element: HTMLElement): boolean {
    if (this.contextLost) return false;
    if (!this.htmlOverlayPass) {
      this.htmlOverlayPass = new HtmlOverlayPass(this.gl);
    }
    return this.htmlOverlayPass.syncElement(this.canvas, element);
  }

  setHtmlFocusOverlay(placement: HtmlOverlayPlacement | null): void {
    this.htmlFocusPlacement = placement;
  }

  uploadGlyphAtlas(atlas: GlyphAtlasUpload): void {
    this.lastAtlas = atlas;
    if (this.contextLost) return;
    const { gl } = this;
    if (this.glyphAtlasTex) gl.deleteTexture(this.glyphAtlasTex);
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      atlas.width,
      atlas.height,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      atlas.alphaTexels,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.glyphAtlasTex = tex;
  }

  uploadTile(tile: TileUploadData, options?: { pinned?: boolean }): void {
    const key = tileKey(tile.coord);
    const pinned = options?.pinned ?? this.tileCache.isPinned(tile.coord);
    this.pendingTiles.delete(key);
    this.rawTileRetention.set(key, { tile, pinned });
    if (this.rawTileRetention.size > 192) {
      for (const [k, rec] of this.rawTileRetention) {
        if (this.rawTileRetention.size <= 192) break;
        if (rec.pinned) continue;
        this.rawTileRetention.delete(k);
      }
    }
    if (this.contextLost) return;

    const { gl } = this;
    const side = Math.round(Math.sqrt(tile.terrainField.length / 4)) || 66;
    const terrainTex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, terrainTex);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32F,
      side,
      side,
      0,
      gl.RGBA,
      gl.FLOAT,
      tile.terrainField,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const buildMeshMap = (
      dict: Record<string, RawIndexedBuffers>,
      layout: ReadonlyArray<{ size: number; offsetBytes: number }>,
      strideBytes: number,
      isSymbol = false,
    ) => {
      const out = new Map<string, GpuMeshEntry>();
      for (const [src, raw] of Object.entries(dict)) {
        if (raw.indices.length === 0) continue;
        const vao = gl.createVertexArray()!;
        const vbo = gl.createBuffer()!;
        const ibo = gl.createBuffer()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, raw.vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, raw.indices, gl.STATIC_DRAW);
        layout.forEach((attr, loc) => {
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, attr.size, gl.FLOAT, false, strideBytes, attr.offsetBytes);
        });
        gl.bindVertexArray(null);
        out.set(src, {
          vao,
          vbo,
          ibo,
          indexCount: raw.indices.length,
          ...(isSymbol ? { symbolBoxes: extractSymbolBoxes(raw.vertices) } : {}),
        });
      }
      return out;
    };

    const polygons = buildMeshMap(
      tile.polygons,
      [
        { size: 2, offsetBytes: 0 },
        { size: 4, offsetBytes: 8 },
      ],
      24,
    );
    const lines = buildMeshMap(
      tile.lines,
      [
        { size: 2, offsetBytes: 0 },
        { size: 2, offsetBytes: 8 },
        { size: 2, offsetBytes: 16 },
        { size: 4, offsetBytes: 24 },
      ],
      40,
    );
    const symbols = buildMeshMap(
      tile.symbols,
      [
        { size: 2, offsetBytes: 0 },
        { size: 2, offsetBytes: 8 },
        { size: 2, offsetBytes: 16 },
        { size: 4, offsetBytes: 24 },
      ],
      40,
      true,
    );

    this.tileCache.set(tile.coord, { terrainTex, polygons, lines, symbols }, { pinned });
  }

  /**
   * Hit-tests only the symbols that are actually drawn on screen in the current viewport & style
   * (using the exact non-culled glyph/icon quads uploaded in each visible tile, shader zoom scales,
   * and zoom visibility cutoffs). Returns `null` if no visible clickable label is under `(sx, sy)`.
   */
  queryVisibleSymbolAt(sx: number, sy: number): VisibleSymbolHit | null {
    const zoom = this.camera.zoom;
    const widthPx = this.camera.widthPx;
    const heightPx = this.camera.heightPx;
    if (widthPx <= 0 || heightPx <= 0) return null;

    const visibleSymbolLayers = this.style.layers.filter(
      (layer) =>
        layer.primitive === 'symbol' &&
        layer.visible !== false &&
        (layer.opacity ?? 1.0) > 0.01 &&
        (layer.minZoom === undefined || zoom >= layer.minZoom) &&
        (layer.maxZoom === undefined || zoom <= layer.maxZoom),
    );
    if (visibleSymbolLayers.length === 0) return null;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const fbWidth = this.canvas.width || Math.max(1, Math.round(widthPx * dpr));
    const fbHeight = this.canvas.height || Math.max(1, Math.round(heightPx * dpr));
    const visibleCoords = this.camera.visibleTiles(20);

    const matrixByDataKey = new Map<string, Float32Array>();
    const getTileMat = (c: TileCoord): Float32Array => {
      const k = tileKey(c);
      let m = matrixByDataKey.get(k);
      if (!m) {
        m = this.camera.computeTileMatrix(c, 4096);
        matrixByDataKey.set(k, m);
      }
      return m;
    };

    interface QuerySlot {
      gpu: GpuTileEntry;
      mat: Float32Array;
      clipMinX: number;
      clipMinY: number;
      clipMaxX: number;
      clipMaxY: number;
      clipped: boolean;
    }
    const slots: QuerySlot[] = [];
    const seenExact = new Set<string>();
    for (const coord of visibleCoords) {
      const coverage = this.tileCache.resolveCoverage(coord, 3);
      for (let ci = 0; ci < coverage.length; ci++) {
        const slot = coverage[ci]!;
        const mat = getTileMat(slot.dataCoord);
        if (slot.isExact) {
          const rk = tileKey(slot.dataCoord);
          if (!seenExact.has(rk)) {
            seenExact.add(rk);
            slots.push({
              gpu: slot.entry,
              mat,
              clipMinX: -Infinity,
              clipMinY: -Infinity,
              clipMaxX: Infinity,
              clipMaxY: Infinity,
              clipped: false,
            });
          }
        } else {
          const [scX, scY, scW, scH] = this.camera.computeTileScissorRect(slot.slotCoord, fbWidth, fbHeight);
          if (scW <= 0 || scH <= 0) continue;
          slots.push({
            gpu: slot.entry,
            mat,
            clipMinX: scX / dpr,
            clipMaxX: (scX + scW) / dpr,
            clipMinY: (fbHeight - (scY + scH)) / dpr,
            clipMaxY: (fbHeight - scY) / dpr,
            clipped: true,
          });
        }
      }
    }
    if (slots.length === 0) return null;

    // Exact zoom scales from SYMBOL_VERTEX_GLSL
    const settlementScale = 1.0 + (1.48 - 1.0) * smoothstep01(4.0, 12.0, zoom);
    const realmScale = 1.0 + (1.38 - 1.0) * smoothstep01(3.5, 8.0, zoom);
    const microScale = 1.0 + (1.38 - 1.0) * smoothstep01(13.5, 18.0, zoom);
    const featureScale = settlementScale;

    let best: VisibleSymbolHit | null = null;
    let bestPriority = -1;
    let bestDist = Infinity;

    for (const layer of visibleSymbolLayers) {
      for (let si = 0; si < slots.length; si++) {
        const slot = slots[si]!;
        if (
          slot.clipped &&
          (sx < slot.clipMinX || sx > slot.clipMaxX || sy < slot.clipMinY || sy > slot.clipMaxY)
        ) {
          continue;
        }
        const mesh = slot.gpu.symbols.get(layer.source);
        const boxes = mesh?.symbolBoxes;
        if (!boxes || boxes.length === 0) continue;
        const m = slot.mat;

        for (let bi = 0; bi < boxes.length; bi++) {
          const b = boxes[bi]!;
          const cat = b.category;
          let kind: VisibleSymbolHit['kind'] | null = null;
          let priority = 0;
          let scale = 1.0;
          let padPx = -2.0; // trim outer transparent SDF atlas pad so hit box hugs visible letters + halo

          if (cat >= 4.5 && cat < 5.5) {
            kind = 'realm';
            priority = 2;
            scale = realmScale;
          } else if (cat >= 0.5 && cat < 4.5) {
            if (zoom >= 14.5) continue; // macroShown = 1 - step(14.5, u_zoom)
            kind = 'city';
            priority = 3;
            scale = settlementScale;
          } else if (cat >= 10.5 && cat < 14.5) {
            if (zoom >= 11.0) continue; // iconShown = 1 - step(11.0, u_zoom)
            kind = 'city';
            // Capital star beats realm text; tiny non-capital dots yield to overlapping realm text
            priority = cat >= 13.5 ? 3 : 1;
            scale = settlementScale;
            padPx = 3.0; // analytical marker icon has no SDF text atlas pad
          } else if (cat >= 19.5 && cat < 20.5) {
            if (zoom < 14.0) continue; // wardShown = step(14.0, u_zoom)
            kind = 'ward';
            priority = 4;
            scale = microScale;
          } else if (cat >= 20.5 && cat < 29.5) {
            if (zoom < 15.0) continue; // landmarkShown = step(15.0, u_zoom)
            kind = 'landmark';
            priority = 5;
            scale = microScale;
          } else if (cat >= 29.5 && cat < 31.5) {
            kind = 'volcano';
            priority = 3;
            scale = featureScale;
          } else if (cat >= 31.5 && cat < 39.5) {
            kind = 'volcano';
            priority = 3;
            scale = featureScale;
            padPx = 3.0; // analytical volcano marker icon has no SDF text pad
          } else if (cat >= 39.5 && cat < 45.5) {
            if (zoom < 6.5 || zoom >= 14.0) continue; // ruralTextShown = step(6.5, u_zoom) * (1 - step(14.0, u_zoom))
            kind = 'rural-site';
            priority = 3;
            scale = featureScale;
          } else if (cat >= 49.5 && cat < 55.5) {
            if (zoom >= 14.0) continue; // ruralIconShown = 1 - step(14.0, u_zoom)
            kind = 'rural-site';
            priority = 3;
            scale = featureScale;
            padPx = 3.0; // analytical rural/mine marker icon has no SDF text pad
          } else if (cat >= 59.5 && cat < 63.5) {
            if (zoom < 4.0) continue; // matches naturalTextShown
            kind = 'natural-landmark';
            priority = 2;
            scale = featureScale;
          } else if (cat >= 69.5 && cat < 73.5) {
            kind = 'natural-landmark';
            priority = 2;
            scale = featureScale;
            padPx = 3.0; // analytical natural landmark marker icon has no SDF text pad
          } else {
            continue;
          }

          if (priority < bestPriority) continue;

          const clipX = m[0]! * b.anchorX + m[4]! * b.anchorY + m[12]!;
          const clipY = m[1]! * b.anchorX + m[5]! * b.anchorY + m[13]!;
          const clipW = m[3]! * b.anchorX + m[7]! * b.anchorY + m[15]!;
          if (Math.abs(clipW) < 1e-6) continue;
          const anchorScreenX = ((clipX / clipW) * 0.5 + 0.5) * widthPx;
          const anchorScreenY = (0.5 - (clipY / clipW) * 0.5) * heightPx;

          const left = anchorScreenX + b.minOffX * scale - padPx;
          const right = anchorScreenX + b.maxOffX * scale + padPx;
          const top = anchorScreenY + b.minOffY * scale - padPx;
          const bottom = anchorScreenY + b.maxOffY * scale + padPx;
          if (sx < left || sx > right || sy < top || sy > bottom) continue;

          const centerX = (left + right) * 0.5;
          const centerY = (top + bottom) * 0.5;
          const dist = Math.hypot(sx - centerX, sy - centerY);
          if (priority > bestPriority || dist < bestDist) {
            const [lon, lat] = this.camera.screenToLonLat(anchorScreenX, anchorScreenY);
            bestPriority = priority;
            bestDist = dist;
            best = {
              lon,
              lat,
              anchorScreenX,
              anchorScreenY,
              category: cat,
              kind,
              source: layer.source,
            };
          }
        }
      }
    }

    return best;
  }

  private ensureMrtFramebuffer(width: number, height: number): void {
    if (this.mrtFbo && this.mrtWidth === width && this.mrtHeight === height) return;
    const { gl } = this;
    if (this.mrtFbo) gl.deleteFramebuffer(this.mrtFbo);
    if (this.mrtColorTex) gl.deleteTexture(this.mrtColorTex);
    if (this.mrtAuxTex) gl.deleteTexture(this.mrtAuxTex);
    if (this.mrtDepthStencilRb) gl.deleteRenderbuffer?.(this.mrtDepthStencilRb);
    if (this.pingPongFbo) gl.deleteFramebuffer(this.pingPongFbo);
    if (this.pingPongColorTex) gl.deleteTexture(this.pingPongColorTex);

    const makeTex = () => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };

    this.mrtColorTex = makeTex();
    this.mrtAuxTex = makeTex();
    this.mrtFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.mrtFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.mrtColorTex,
      0,
    );
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT1,
      gl.TEXTURE_2D,
      this.mrtAuxTex,
      0,
    );

    const rb = gl.createRenderbuffer?.() ?? null;
    if (rb) {
      const renderbufferTarget = gl.RENDERBUFFER ?? 0x8d41;
      const depth24Stencil8 = gl.DEPTH24_STENCIL8 ?? 0x88f0;
      const depthStencilAttach = gl.DEPTH_STENCIL_ATTACHMENT ?? 0x821a;
      gl.bindRenderbuffer?.(renderbufferTarget, rb);
      gl.renderbufferStorage?.(renderbufferTarget, depth24Stencil8, width, height);
      gl.framebufferRenderbuffer?.(gl.FRAMEBUFFER, depthStencilAttach, renderbufferTarget, rb);
      gl.bindRenderbuffer?.(renderbufferTarget, null);
      this.mrtDepthStencilRb = rb;
    }

    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);

    this.pingPongColorTex = makeTex();
    this.pingPongFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingPongFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.pingPongColorTex,
      0,
    );
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.mrtWidth = width;
    this.mrtHeight = height;
  }

  private applyStencilMode(mode?: StencilMode): void {
    const { gl } = this;
    const stencilCap = gl.STENCIL_TEST ?? 0x0b90;
    const always = gl.ALWAYS ?? 0x0207;
    const equal = gl.EQUAL ?? 0x0202;
    const keep = gl.KEEP ?? 0x1e00;
    const replace = gl.REPLACE ?? 0x1e01;

    if (mode === 'write-mask') {
      gl.enable(stencilCap);
      gl.stencilFunc?.(always, 1, 0xff);
      gl.stencilOp?.(keep, keep, replace);
      gl.stencilMask?.(0xff);
    } else if (mode === 'clear-mask') {
      gl.enable(stencilCap);
      gl.stencilFunc?.(always, 0, 0xff);
      gl.stencilOp?.(keep, keep, replace);
      gl.stencilMask?.(0xff);
    } else if (mode === 'test-mask') {
      gl.enable(stencilCap);
      gl.stencilFunc?.(equal, 1, 0xff);
      gl.stencilOp?.(keep, keep, keep);
      gl.stencilMask?.(0x00);
    } else {
      gl.disable?.(stencilCap);
    }
  }

  private applyProgramUniforms(
    prog: WebGLProgram,
    globals?: Record<string, number | number[]>,
    uniforms?: Record<string, number | number[]>,
  ): void {
    const { gl } = this;
    let dirty = this.dirtyUniforms.get(prog);
    if (dirty && dirty.size > 0) {
      for (const [name, arity] of dirty) {
        if ((globals && name in globals) || (uniforms && name in uniforms)) continue;
        const loc = this.getUniformLocationCached(prog, name);
        if (loc) {
          if (arity === 1) gl.uniform1f(loc, 0);
          else if (arity === 2) gl.uniform2f(loc, 0, 0);
          else if (arity === 3) gl.uniform3f(loc, 0, 0, 0);
          else gl.uniform4f(loc, 0, 0, 0, 0);
        }
        dirty.delete(name);
      }
    }
    const writeMap = (map?: Record<string, number | number[]>) => {
      if (!map) return;
      for (const [name, val] of Object.entries(map)) {
        const loc = this.getUniformLocationCached(prog, name);
        if (!loc) continue;
        if (!dirty) {
          dirty = new Map();
          this.dirtyUniforms.set(prog, dirty);
        }
        if (typeof val === 'number') {
          gl.uniform1f(loc, val);
          dirty.set(name, 1);
        } else if (val.length === 2) {
          gl.uniform2f(loc, val[0]!, val[1]!);
          dirty.set(name, 2);
        } else if (val.length === 3) {
          gl.uniform3f(loc, val[0]!, val[1]!, val[2]!);
          dirty.set(name, 3);
        } else if (val.length === 4) {
          gl.uniform4f(loc, val[0]!, val[1]!, val[2]!, val[3]!);
          dirty.set(name, 4);
        }
      }
    };
    writeMap(globals);
    writeMap(uniforms);
  }

  renderFrame(nowMs: number = 0): void {
    if (this.contextLost) return;
    const { gl } = this;
    const width = this.canvas.width || 800;
    const height = this.canvas.height || 600;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

    const visibleCoords = this.camera.visibleTiles(20);

    interface PreparedSlot {
      slotCoord: TileCoord;
      dataCoord: TileCoord;
      gpu: GpuTileEntry;
      sx: number;
      sy: number;
      sw: number;
      sh: number;
      mat: Float32Array;
    }
    interface PreparedSymbolTile {
      coord: TileCoord;
      gpu: GpuTileEntry;
      mat: Float32Array;
    }

    const resolvedSlots: PreparedSlot[] = [];
    const resolvedSymbols: PreparedSymbolTile[] = [];
    const fallbackSymbolSlots: PreparedSlot[] = [];
    const seenSymbolKeys = new Set<string>();
    const matrixByDataKey = new Map<string, Float32Array>();

    const getTileMat = (c: TileCoord): Float32Array => {
      const k = tileKey(c);
      let m = matrixByDataKey.get(k);
      if (!m) {
        m = this.camera.computeTileMatrix(c, 4096);
        matrixByDataKey.set(k, m);
      }
      return m;
    };

    for (const coord of visibleCoords) {
      if (!this.tileCache.hasFresh(coord)) {
        const k = tileKey(coord);
        if (!this.pendingTiles.has(k)) {
          this.pendingTiles.add(k);
          this.options.onRequestTile?.(coord);
        }
      }
      const coverage = this.tileCache.resolveCoverage(coord, 3);
      for (let ci = 0; ci < coverage.length; ci++) {
        const slot = coverage[ci]!;
        const [sx, sy, sw, sh] = this.camera.computeTileScissorRect(slot.slotCoord, width, height);
        if (sw <= 0 || sh <= 0) continue;
        const mat = getTileMat(slot.dataCoord);
        const prepared: PreparedSlot = {
          slotCoord: slot.slotCoord,
          dataCoord: slot.dataCoord,
          gpu: slot.entry,
          sx,
          sy,
          sw,
          sh,
          mat,
        };
        resolvedSlots.push(prepared);
        if (slot.isExact) {
          const rk = tileKey(slot.dataCoord);
          if (!seenSymbolKeys.has(rk)) {
            seenSymbolKeys.add(rk);
            resolvedSymbols.push({ coord: slot.dataCoord, gpu: slot.entry, mat });
          }
        } else {
          fallbackSymbolSlots.push(prepared);
        }
      }
    }

    const activePostPasses = (this.style.postProcess ?? []).filter((p) => p.enabled !== false);
    if (activePostPasses.length > 0) {
      this.ensureMrtFramebuffer(width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.mrtFbo);
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    gl.viewport(0, 0, width, height);
    const bg = this.style.backgroundColor;
    gl.stencilMask?.(0xff);
    gl.clearStencil?.(0);
    gl.clearColor(bg[0], bg[1], bg[2], bg[3]);
    gl.clear(gl.COLOR_BUFFER_BIT | (gl.STENCIL_BUFFER_BIT ?? 0x0400));
    if (activePostPasses.length > 0) {
      gl.clearBufferfv?.(gl.COLOR ?? 0x1800, 1, AUX_CLEAR_ZERO);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const cosLat = Math.max(0.15, Math.cos((this.camera.centerLat * Math.PI) / 180));
    const pxPerMeter =
      (512 * 2 ** this.camera.zoom) / (2 * Math.PI * this.planetRadiusMeters * cosLat);
    const scissorCap = gl.SCISSOR_TEST ?? 0x0c11;
    let highlightDrawn = false;

    for (const layer of this.style.layers) {
      if (layer.visible === false) continue;
      if (layer.minZoom !== undefined && this.camera.zoom < layer.minZoom) continue;
      if (layer.maxZoom !== undefined && this.camera.zoom > layer.maxZoom) continue;

      const prog = this.layerPrograms.get(layer.id);
      if (!prog) continue;

      // Skip binding program & uniforms when no visible tile has geometry for this layer
      if (layer.primitive === 'symbol') {
        if (!this.glyphAtlasTex) continue;
        let hasAny = false;
        for (let i = 0; i < resolvedSymbols.length; i++) {
          if (resolvedSymbols[i]!.gpu.symbols.has(layer.source)) {
            hasAny = true;
            break;
          }
        }
        if (!hasAny) {
          for (let i = 0; i < fallbackSymbolSlots.length; i++) {
            if (fallbackSymbolSlots[i]!.gpu.symbols.has(layer.source)) {
              hasAny = true;
              break;
            }
          }
        }
        if (!hasAny) continue;
        if (!highlightDrawn && this.highlightRing) {
          this.drawHighlightRing(gl);
          highlightDrawn = true;
        }
      } else if (layer.primitive === 'terrain-field') {
        if (resolvedSlots.length === 0) continue;
      } else {
        let hasAny = false;
        const isPoly = layer.primitive === 'polygon';
        for (let i = 0; i < resolvedSlots.length; i++) {
          const dict = isPoly ? resolvedSlots[i]!.gpu.polygons : resolvedSlots[i]!.gpu.lines;
          if (dict.has(layer.source)) {
            hasAny = true;
            break;
          }
        }
        if (!hasAny) continue;
      }

      this.applyStencilMode(layer.stencilMode);
      gl.useProgram(prog);
      gl.uniform1f(this.getUniformLocationCached(prog, 'u_zoom'), this.camera.zoom);
      gl.uniform2f(
        this.getUniformLocationCached(prog, 'u_viewportSize'),
        this.camera.widthPx,
        this.camera.heightPx,
      );
      gl.uniform1f(this.getUniformLocationCached(prog, 'u_pixelRatio'), dpr);
      gl.uniform1f(this.getUniformLocationCached(prog, 'u_time'), nowMs * 0.001);
      gl.uniform1f(this.getUniformLocationCached(prog, 'u_layerOpacity'), layer.opacity ?? 1.0);
      gl.uniform1f(this.getUniformLocationCached(prog, 'u_pxPerMeter'), pxPerMeter);
      this.applyProgramUniforms(prog, this.style.globals, layer.uniforms);

      const uTileMatrixLoc = this.getUniformLocationCached(prog, 'u_tileMatrix');
      const uTileCoordLoc = this.getUniformLocationCached(prog, 'u_tileCoord');

      if (layer.primitive === 'symbol') {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.glyphAtlasTex);
        gl.uniform1i(this.getUniformLocationCached(prog, 'u_glyphAtlasTex'), 0);

        gl.disable?.(scissorCap);
        for (let i = 0; i < resolvedSymbols.length; i++) {
          const { coord, gpu, mat } = resolvedSymbols[i]!;
          const mesh = gpu.symbols.get(layer.source);
          if (!mesh) continue;
          gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
          gl.uniform3f(uTileCoordLoc, coord.z, coord.x, coord.y);
          gl.bindVertexArray(mesh.vao);
          gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
          gl.bindVertexArray(null);
        }
        if (fallbackSymbolSlots.length > 0) {
          gl.enable?.(scissorCap);
          for (let i = 0; i < fallbackSymbolSlots.length; i++) {
            const { dataCoord, gpu, sx, sy, sw, sh, mat } = fallbackSymbolSlots[i]!;
            const mesh = gpu.symbols.get(layer.source);
            if (!mesh) continue;
            gl.scissor?.(sx, sy, sw, sh);
            gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
            gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
            gl.bindVertexArray(mesh.vao);
            gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
            gl.bindVertexArray(null);
          }
        }
      } else if (layer.primitive === 'terrain-field') {
        const uTerrainLoc = this.getUniformLocationCached(prog, 'u_terrainTex');
        gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(uTerrainLoc, 0);
        gl.enable?.(scissorCap);
        gl.bindVertexArray(this.unitQuadVao);
        for (let i = 0; i < resolvedSlots.length; i++) {
          const { dataCoord, gpu, sx, sy, sw, sh, mat } = resolvedSlots[i]!;
          gl.scissor?.(sx, sy, sw, sh);
          gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
          gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
          gl.bindTexture(gl.TEXTURE_2D, gpu.terrainTex);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
        gl.bindVertexArray(null);
      } else {
        const isPoly = layer.primitive === 'polygon';
        const roadPassLoc = !isPoly ? this.getUniformLocationCached(prog, 'u_roadPass') : null;
        const multiPassRoads =
          !isPoly && roadPassLoc !== null && (layer.id === 'city-streets' || layer.id === 'routes');
        const roadPasses =
          layer.id === 'city-streets' ? [1.0, 2.0, 3.0] : layer.id === 'routes' ? [1.0, 2.0] : null;
        if (!multiPassRoads && roadPassLoc !== null) {
          gl.uniform1f(roadPassLoc, 0.0);
        }
        gl.enable?.(scissorCap);
        for (let i = 0; i < resolvedSlots.length; i++) {
          const { dataCoord, gpu, sx, sy, sw, sh, mat } = resolvedSlots[i]!;
          const mesh = (isPoly ? gpu.polygons : gpu.lines).get(layer.source);
          if (!mesh) continue;
          gl.scissor?.(sx, sy, sw, sh);
          gl.uniformMatrix4fv(uTileMatrixLoc, false, mat);
          gl.uniform3f(uTileCoordLoc, dataCoord.z, dataCoord.x, dataCoord.y);
          gl.bindVertexArray(mesh.vao);
          if (multiPassRoads && roadPasses) {
            for (let pi = 0; pi < roadPasses.length; pi++) {
              gl.uniform1f(roadPassLoc, roadPasses[pi]!);
              gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
            }
          } else {
            gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
          }
          gl.bindVertexArray(null);
        }
      }
    }

    if (!highlightDrawn && this.highlightRing) {
      this.drawHighlightRing(gl);
    }

    gl.disable?.(scissorCap);
    gl.disable?.(gl.STENCIL_TEST ?? 0x0b90);

    if (activePostPasses.length > 0) {
      gl.disable?.(gl.BLEND);
      let inputColorTex = this.mrtColorTex;
      for (let i = 0; i < activePostPasses.length; i++) {
        const pass = activePostPasses[i]!;
        const isLast = i === activePostPasses.length - 1;
        const prog = this.postPrograms.get(pass.id)!;

        if (isLast) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        } else {
          const targetFbo = inputColorTex === this.mrtColorTex ? this.pingPongFbo : this.mrtFbo;
          gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
        }

        gl.viewport(0, 0, width, height);
        gl.useProgram(prog);
        gl.uniform2f(this.getUniformLocationCached(prog, 'u_viewportSize'), width, height);
        gl.uniform1f(this.getUniformLocationCached(prog, 'u_pixelRatio'), dpr);
        gl.uniform1f(this.getUniformLocationCached(prog, 'u_zoom'), this.camera.zoom);
        gl.uniform1f(this.getUniformLocationCached(prog, 'u_time'), nowMs * 0.001);
        this.applyProgramUniforms(prog, undefined, pass.uniforms);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, inputColorTex);
        gl.uniform1i(this.getUniformLocationCached(prog, 'u_sceneColorTex'), 0);

        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.mrtAuxTex);
        gl.uniform1i(this.getUniformLocationCached(prog, 'u_sceneAuxTex'), 1);

        gl.bindVertexArray(this.unitQuadVao);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.bindVertexArray(null);

        inputColorTex =
          inputColorTex === this.mrtColorTex ? this.pingPongColorTex : this.mrtColorTex;
      }
    }

    if (this.htmlFocusPlacement && this.htmlOverlayPass?.hasTexture()) {
      gl.viewport(0, 0, width, height);
      this.htmlOverlayPass.draw(
        this.htmlFocusPlacement,
        this.camera.widthPx,
        this.camera.heightPx,
      );
    }
  }

  private disposeGpuTile(entry: GpuTileEntry): void {
    if (this.contextLost) return;
    const { gl } = this;
    gl.deleteTexture(entry.terrainTex);
    for (const dict of [entry.polygons, entry.lines, entry.symbols]) {
      for (const m of dict.values()) {
        gl.deleteVertexArray(m.vao);
        gl.deleteBuffer(m.vbo);
        gl.deleteBuffer(m.ibo);
      }
    }
  }

  clearTiles(): void {
    this.pendingTiles.clear();
    this.rawTileRetention.clear();
    this.tileCache.clear();
  }

  destroy(): void {
    this.clearTiles();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    const { gl } = this;
    const deleted = new Set<WebGLProgram>();
    for (const entry of this.programCache.values()) {
      if (!deleted.has(entry.program)) {
        deleted.add(entry.program);
        gl.deleteProgram(entry.program);
      }
    }
    this.programCache.clear();
    this.layerPrograms.clear();
    this.postPrograms.clear();
    if (this.glyphAtlasTex) gl.deleteTexture(this.glyphAtlasTex);
    if (this.unitQuadVao) gl.deleteVertexArray(this.unitQuadVao);
    if (this.unitQuadVbo) gl.deleteBuffer(this.unitQuadVbo);
    if (this.highlightVao) gl.deleteVertexArray(this.highlightVao);
    if (this.highlightVbo) gl.deleteBuffer(this.highlightVbo);
    this.highlightProgram = null;
    this.highlightVao = null;
    this.highlightVbo = null;
    if (this.mrtFbo) gl.deleteFramebuffer(this.mrtFbo);
    if (this.mrtColorTex) gl.deleteTexture(this.mrtColorTex);
    if (this.mrtAuxTex) gl.deleteTexture(this.mrtAuxTex);
    if (this.mrtDepthStencilRb) gl.deleteRenderbuffer?.(this.mrtDepthStencilRb);
    if (this.pingPongFbo) gl.deleteFramebuffer(this.pingPongFbo);
    if (this.pingPongColorTex) gl.deleteTexture(this.pingPongColorTex);
    this.htmlOverlayPass?.destroy();
    this.htmlOverlayPass = null;
  }
}
