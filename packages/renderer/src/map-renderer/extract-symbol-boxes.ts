// `RawIndexedBuffers`, `TileUploadData`, `GlyphAtlasUpload`, `DrawnSymbolBox`, `VisibleSymbolHit`, `extractSymbolBoxes` and what goes with them.
import type { MapStyleSpec, ShaderDiagnostic } from '../style-spec.js';
import type { TileCoord } from '@fantasy-maps/core';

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
  // Drop bare town and seat dots (cat 11..13) whose text label was collision-culled so only those
  // with an actually visible label can be hovered/clicked. A capital star (cat 14) is a primary
  // marker drawn whether or not its name fits, like a volcano, so it stays clickable on its own.
  return raw.filter(
    (b) =>
      !(b.category >= 10.5 && b.category < 13.5) || labeledCityAnchors.has(`${b.anchorX},${b.anchorY}`),
  );
}

export const smoothstep01 = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface GpuMeshEntry {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  indexCount: number;
  symbolBoxes?: DrawnSymbolBox[];
}

export interface GpuTileEntry {
  terrainTex: WebGLTexture;
  polygons: Map<string, GpuMeshEntry>;
  lines: Map<string, GpuMeshEntry>;
  symbols: Map<string, GpuMeshEntry>;
}

export interface MapRendererOptions {
  initialStyle: MapStyleSpec;
  onRequestTile?: (coord: TileCoord) => void;
  onShaderDiagnostics?: (diagnostics: ShaderDiagnostic[]) => void;
}

export const AUX_CLEAR_ZERO = new Float32Array([0, 0, 0, 0]);
