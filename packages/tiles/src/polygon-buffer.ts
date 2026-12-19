/**
 * Fills a tile's polygon features (overlays, city ground, water and buildings) into GPU buffers. The
 * triangles come from the Rust/WASM polygon filler (`fillPolygonsWasm` from
 * `@fantasy-maps/worldgen`), one call per layer.
 */

/** Fill triangles of many polygons; see `fillPolygonsWasm` in `@fantasy-maps/worldgen`. */
export type PolygonFiller = (coords: Float64Array, ringEnds: Uint32Array, polygonEnds: Uint32Array) => Uint32Array;

let polygonFiller: PolygonFiller | null = null;

/** Registers the Rust/WASM polygon filler. Every worker that compiles tiles must register it first. */
export function setPolygonFiller(fn: PolygonFiller | null): void {
  polygonFiller = fn;
}

export interface VtLikeFeature {
  id?: number | string;
  type: 1 | 2 | 3;
  tags?: Record<string, unknown> | null;
  geometry: Array<Array<[number, number]> | [number, number]>;
}

export interface PolygonGpuBuffers {
  vertices: Float32Array; // [posX, posY, featureId, category, scalarA, scalarB]
  indices: Uint32Array;
}

type Ring = ReadonlyArray<[number, number]>;

function signedRingArea(ring: Ring): number {
  let area = 0;
  for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
    area += (ring[j]![0] - ring[i]![0]) * (ring[i]![1] + ring[j]![1]);
  }
  return area;
}

/**
 * A feature's rings as polygons: each ring wound like the first starts a polygon, and the rings
 * wound the other way after it are its holes (the order our tile slicer writes them in).
 */
function polygonsOf(rings: readonly Ring[]): Ring[][] {
  const polygons: Ring[][] = [];
  let outerSign = 0;
  for (const ring of rings) {
    if (ring.length < 4) continue;
    const area = signedRingArea(ring);
    if (area === 0) continue;
    const sign = area > 0 ? 1 : -1;
    if (polygons.length === 0 || sign === outerSign) {
      polygons.push([ring]);
      outerSign = sign;
    } else {
      polygons[polygons.length - 1]!.push(ring);
    }
  }
  return polygons;
}

/** Every polygon of a layer, laid out for one filler call, and each point's vertex attributes. */
class PolygonBatch {
  coords: number[] = [];
  ringEnds: number[] = [];
  polygonEnds: number[] = [];
  /** `[featureId, category, scalarA, scalarB]` per point. */
  attrs: number[] = [];

  add(polygon: Ring[], fid: number, cat: number, scalarA: number, scalarB: number): void {
    for (const ring of polygon) {
      for (const [x, y] of ring) {
        this.coords.push(x, y);
        this.attrs.push(fid, cat, scalarA, scalarB);
      }
      this.ringEnds.push(this.coords.length >>> 1);
    }
    this.polygonEnds.push(this.ringEnds.length);
  }

  /** The points as vertices, and the filler's triangles less those that collapse in Float32. */
  fill(filler: PolygonFiller): PolygonGpuBuffers {
    const n = this.coords.length >>> 1;
    const vertices = new Float32Array(n * 6);
    for (let i = 0; i < n; i++) {
      vertices[i * 6] = this.coords[i * 2]!;
      vertices[i * 6 + 1] = this.coords[i * 2 + 1]!;
      for (let k = 0; k < 4; k++) vertices[i * 6 + 2 + k] = this.attrs[i * 4 + k]!;
    }
    const tris = filler(new Float64Array(this.coords), new Uint32Array(this.ringEnds), new Uint32Array(this.polygonEnds));
    const indices = new Uint32Array(tris.length);
    let len = 0;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t]! * 6;
      const b = tris[t + 1]! * 6;
      const c = tris[t + 2]! * 6;
      const ax = vertices[a]!;
      const ay = vertices[a + 1]!;
      const cross = (vertices[b]! - ax) * (vertices[c + 1]! - ay) - (vertices[c]! - ax) * (vertices[b + 1]! - ay);
      if (Math.abs(cross) <= 1e-5) continue;
      indices[len++] = tris[t]!;
      indices[len++] = tris[t + 1]!;
      indices[len++] = tris[t + 2]!;
    }
    return { vertices, indices: indices.slice(0, len) };
  }
}

const EMPTY_POLY_F32 = new Float32Array(0);
const EMPTY_POLY_U32 = new Uint32Array(0);

/** Fills the polygon features (`type === 3`) of one tile layer. */
export function triangulateVtPolygons(features: ReadonlyArray<VtLikeFeature>): PolygonGpuBuffers {
  const batch = new PolygonBatch();
  for (const f of features) {
    if (f.type !== 3) continue;
    const fid = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
    const cat = Number(f.tags?.category ?? 0);
    const scalarA = Number(f.tags?.scalarA ?? 0);
    const scalarB = Number(f.tags?.scalarB ?? 0);
    for (const polygon of polygonsOf(f.geometry as Ring[])) batch.add(polygon, fid, cat, scalarA, scalarB);
  }
  if (batch.polygonEnds.length === 0) return { vertices: EMPTY_POLY_F32, indices: EMPTY_POLY_U32 };
  if (!polygonFiller) {
    throw new Error('triangulateVtPolygons: no polygon filler; call setPolygonFiller(fillPolygonsWasm) after initWorldgen()');
  }
  return batch.fill(polygonFiller);
}
