import earcut, { flatten } from 'earcut';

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

export function triangulateVtPolygons(features: ReadonlyArray<VtLikeFeature>): PolygonGpuBuffers {
  const verts: number[] = [];
  const indices: number[] = [];
  let vertexBase = 0;

  for (const f of features) {
    if (f.type !== 3) continue;
    const rings = f.geometry as Array<Array<[number, number]>>;
    if (rings.length === 0) continue;

    // Group geojson-vt outer rings with their interior hole rings by winding sign
    const polygons: Array<Array<Array<[number, number]>>> = [];
    let currentPoly: Array<Array<[number, number]>> | null = null;
    let outerSign = 0;

    for (const ring of rings) {
      if (ring.length < 4) continue;
      const area = signedRingArea(ring);
      if (area === 0) continue;
      const sign = Math.sign(area);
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

    for (const poly of polygons) {
      const flat = flatten(poly);
      const tris = earcut(flat.vertices, flat.holes, flat.dimensions);
      if (tris.length === 0) continue;

      const ptCount = flat.vertices.length / 2;
      for (let i = 0; i < ptCount; i++) {
        verts.push(
          flat.vertices[i * 2]!,
          flat.vertices[i * 2 + 1]!,
          fid,
          cat,
          scalarA,
          scalarB,
        );
      }
      for (let i = 0; i < tris.length; i++) {
        indices.push(vertexBase + tris[i]!);
      }
      vertexBase += ptCount;
    }
  }

  return {
    vertices: Float32Array.from(verts),
    indices: Uint32Array.from(indices),
  };
}
