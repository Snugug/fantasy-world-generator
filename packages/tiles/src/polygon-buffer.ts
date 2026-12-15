import earcut, { flatten } from 'earcut';

export type EarcutAccelerator = (coords: Float64Array, holeIndices?: Uint32Array) => Uint32Array;

let earcutAccel: EarcutAccelerator | null = null;
const EMPTY_HOLES_U32 = new Uint32Array(0);
let f64Scratch = new Float64Array(4096);
let u32Scratch = new Uint32Array(64);

/** Registers a native WASM `earcut` accelerator for large polygon triangulation. */
export function setEarcutAccelerator(fn: EarcutAccelerator | null): void {
  earcutAccel = fn;
}

/** Triangulates flat 2D coordinates, routing non-trivial rings to the WASM accelerator when registered. */
export function runEarcut2D(flatVerts: readonly number[], holes?: readonly number[]): ArrayLike<number> {
  if (earcutAccel && flatVerts.length >= 48) {
    const n = flatVerts.length;
    if (f64Scratch.length < n) {
      let cap = f64Scratch.length;
      while (cap < n) cap *= 2;
      f64Scratch = new Float64Array(cap);
    }
    for (let i = 0; i < n; i++) f64Scratch[i] = flatVerts[i]!;
    let hSlice = EMPTY_HOLES_U32;
    if (holes && holes.length > 0) {
      const hn = holes.length;
      if (u32Scratch.length < hn) u32Scratch = new Uint32Array(Math.max(hn, u32Scratch.length * 2));
      for (let i = 0; i < hn; i++) u32Scratch[i] = holes[i]!;
      hSlice = u32Scratch.subarray(0, hn);
    }
    return earcutAccel(f64Scratch.subarray(0, n), hSlice);
  }
  return earcut(flatVerts, holes, 2);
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

function signedRingArea(ring: ReadonlyArray<[number, number]>): number {
  let area = 0;
  for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
    area += (ring[j]![0] - ring[i]![0]) * (ring[i]![1] + ring[j]![1]);
  }
  return area;
}

const EMPTY_POLY_F32 = new Float32Array(0);
const EMPTY_POLY_U32 = new Uint32Array(0);

export function triangulateVtPolygons(features: ReadonlyArray<VtLikeFeature>): PolygonGpuBuffers {
  if (features.length === 0) {
    return { vertices: EMPTY_POLY_F32, indices: EMPTY_POLY_U32 };
  }
  let vertCap = 256 * 6;
  let vertLen = 0;
  let verts = new Float32Array(vertCap);
  let idxCap = 512;
  let idxLen = 0;
  let indices = new Uint32Array(idxCap);
  let vertexBase = 0;
  const flatSingle: number[] = [];

  const ensureVerts = (needed: number): void => {
    if (vertLen + needed <= vertCap) return;
    while (vertCap < vertLen + needed) vertCap *= 2;
    const next = new Float32Array(vertCap);
    next.set(verts.subarray(0, vertLen));
    verts = next;
  };

  const ensureIndices = (needed: number): void => {
    if (idxLen + needed <= idxCap) return;
    while (idxCap < idxLen + needed) idxCap *= 2;
    const next = new Uint32Array(idxCap);
    next.set(indices.subarray(0, idxLen));
    indices = next;
  };

  for (let fi = 0; fi < features.length; fi++) {
    const f = features[fi]!;
    if (f.type !== 3) continue;
    const rings = f.geometry as Array<Array<[number, number]>>;
    if (rings.length === 0) continue;

    // Group geojson-vt outer rings with their interior hole rings by winding sign
    const polygons: Array<Array<Array<[number, number]>>> = [];
    let currentPoly: Array<Array<[number, number]>> | null = null;
    let outerSign = 0;

    for (let ri = 0; ri < rings.length; ri++) {
      const ring = rings[ri]!;
      if (ring.length < 4) continue;
      const area = signedRingArea(ring);
      if (area === 0) continue;
      const sign = area > 0 ? 1 : -1;
      if (!currentPoly || sign === outerSign) {
        currentPoly = [ring];
        outerSign = sign;
        polygons.push(currentPoly);
      } else {
        currentPoly.push(ring);
      }
    }

    const fid = typeof f.id === 'number' ? f.id : Number(f.id ?? 0) || 0;
    const cat = Number(f.tags?.category ?? 0);
    const scalarA = Number(f.tags?.scalarA ?? 0);
    const scalarB = Number(f.tags?.scalarB ?? 0);

    for (let pi = 0; pi < polygons.length; pi++) {
      const poly = polygons[pi]!;
      let flatVerts: number[];
      let holes: number[] | undefined;
      if (poly.length === 1) {
        const ring = poly[0]!;
        const rLen = ring.length;
        flatSingle.length = rLen * 2;
        for (let i = 0; i < rLen; i++) {
          const pt = ring[i]!;
          flatSingle[i * 2] = pt[0];
          flatSingle[i * 2 + 1] = pt[1];
        }
        flatVerts = flatSingle;
        holes = undefined;
      } else {
        const flat = flatten(poly);
        flatVerts = flat.vertices;
        holes = flat.holes;
      }

      const tris = runEarcut2D(flatVerts, holes);
      const tLen = tris.length;
      if (tLen === 0) continue;

      const ptCount = flatVerts.length >>> 1;
      ensureVerts(ptCount * 6);
      const vStart = vertLen;
      for (let i = 0; i < ptCount; i++) {
        verts[vertLen++] = flatVerts[i * 2]!;
        verts[vertLen++] = flatVerts[i * 2 + 1]!;
        verts[vertLen++] = fid;
        verts[vertLen++] = cat;
        verts[vertLen++] = scalarA;
        verts[vertLen++] = scalarB;
      }
      ensureIndices(tLen);
      let kept = 0;
      for (let i = 0; i < tLen; i += 3) {
        const i0 = tris[i]!;
        const i1 = tris[i + 1]!;
        const i2 = tris[i + 2]!;
        const ax = verts[vStart + i0 * 6]!;
        const ay = verts[vStart + i0 * 6 + 1]!;
        const bx = verts[vStart + i1 * 6]!;
        const by = verts[vStart + i1 * 6 + 1]!;
        const cx = verts[vStart + i2 * 6]!;
        const cy = verts[vStart + i2 * 6 + 1]!;
        // Drop degenerate / collinear earcut triangles (including after Float32 rounding).
        if (Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) <= 1e-5) continue;
        indices[idxLen++] = vertexBase + i0;
        indices[idxLen++] = vertexBase + i1;
        indices[idxLen++] = vertexBase + i2;
        kept += 3;
      }
      if (kept === 0) {
        vertLen = vStart;
      } else {
        vertexBase += ptCount;
      }
    }
  }

  return {
    vertices: vertLen === 0 ? new Float32Array(0) : verts.slice(0, vertLen),
    indices: idxLen === 0 ? new Uint32Array(0) : indices.slice(0, idxLen),
  };
}
