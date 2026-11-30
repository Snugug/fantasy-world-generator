// `getPreviewCacheEntry`, `lerpRgb`, `sampleHypsometricRamp`, `COL_DEEP_OCEAN`, `COL_MID_OCEAN`, `COL_SHALLOW_SHELF` and what goes with them.
import { buildMesh, rotateSheetUvCw } from '../mesh.js';
import { type PreviewCacheEntry, previewMeshCache } from './generate-topology.js';
import { clamp } from './get-blob-power.js';
import { createWorldMeta } from '@fantasy-maps/core';
import { Delaunay } from 'd3-delaunay';

export function getPreviewCacheEntry(seed: number, width: number, height: number): PreviewCacheEntry {
  const key = `${seed >>> 0}:${width}:${height}`;
  const cached = previewMeshCache.get(key);
  if (cached) return cached;

  if (previewMeshCache.size >= 16) {
    const oldest = previewMeshCache.keys().next().value;
    if (oldest !== undefined) previewMeshCache.delete(oldest);
  }

  const orientation = height > width ? 'portrait' : 'landscape';
  const rot: 0 | 1 = orientation === 'portrait' ? 1 : 0;
  const meta = createWorldMeta(seed, {
    targetCellCount: 1000,
    formatId: '16:9',
    orientation,
  });
  const mesh = buildMesh(meta);
  const n = mesh.cellCount;

  const suPts = new Float64Array(n * 2);
  for (let c = 0; c < n; c++) {
    const u = mesh.canonicalCellU![c]!;
    const v = mesh.canonicalCellV![c]!;
    const [su, sv] = rotateSheetUvCw(u, v, rot);
    suPts[c * 2] = su;
    suPts[c * 2 + 1] = sv;
  }

  const delaunay = new Delaunay(suPts);
  const triangles = delaunay.triangles;
  const triCount = triangles.length / 3;
  const bucketDim = 16;
  const buckets: number[][] = Array.from({ length: bucketDim * bucketDim }, () => []);

  for (let t = 0; t < triCount; t++) {
    const i0 = triangles[t * 3]!;
    const i1 = triangles[t * 3 + 1]!;
    const i2 = triangles[t * 3 + 2]!;
    const x0 = suPts[i0 * 2]!;
    const y0 = suPts[i0 * 2 + 1]!;
    const x1 = suPts[i1 * 2]!;
    const y1 = suPts[i1 * 2 + 1]!;
    const x2 = suPts[i2 * 2]!;
    const y2 = suPts[i2 * 2 + 1]!;

    const bx0 = clamp(Math.floor(Math.min(x0, x1, x2) * bucketDim), 0, bucketDim - 1);
    const bx1 = clamp(Math.floor(Math.max(x0, x1, x2) * bucketDim), 0, bucketDim - 1);
    const by0 = clamp(Math.floor(Math.min(y0, y1, y2) * bucketDim), 0, bucketDim - 1);
    const by1 = clamp(Math.floor(Math.max(y0, y1, y2) * bucketDim), 0, bucketDim - 1);
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        buckets[by * bucketDim + bx]!.push(t);
      }
    }
  }

  const totalPixels = width * height;
  const triC0 = new Uint16Array(totalPixels);
  const triC1 = new Uint16Array(totalPixels);
  const triC2 = new Uint16Array(totalPixels);
  const triW0 = new Float32Array(totalPixels);
  const triW1 = new Float32Array(totalPixels);

  let findHint = 0;
  for (let py = 0; py < height; py++) {
    const sv = 1 - (py + 0.5) / height;
    const by = clamp(Math.floor(sv * bucketDim), 0, bucketDim - 1);
    for (let px = 0; px < width; px++) {
      const su = (px + 0.5) / width;
      const bx = clamp(Math.floor(su * bucketDim), 0, bucketDim - 1);
      const pIdx = py * width + px;
      const candTris = buckets[by * bucketDim + bx]!;

      let matched = false;
      for (let k = 0; k < candTris.length; k++) {
        const t = candTris[k]!;
        const i0 = triangles[t * 3]!;
        const i1 = triangles[t * 3 + 1]!;
        const i2 = triangles[t * 3 + 2]!;
        const x0 = suPts[i0 * 2]!;
        const y0 = suPts[i0 * 2 + 1]!;
        const x1 = suPts[i1 * 2]!;
        const y1 = suPts[i1 * 2 + 1]!;
        const x2 = suPts[i2 * 2]!;
        const y2 = suPts[i2 * 2 + 1]!;
        const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
        if (Math.abs(det) < 1e-12) continue;
        const w0 = ((y1 - y2) * (su - x2) + (x2 - x1) * (sv - y2)) / det;
        const w1 = ((y2 - y0) * (su - x2) + (x0 - x2) * (sv - y2)) / det;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          triC0[pIdx] = i0;
          triC1[pIdx] = i1;
          triC2[pIdx] = i2;
          const cw0 = clamp(w0, 0, 1);
          const cw1 = clamp(w1, 0, 1 - cw0);
          triW0[pIdx] = cw0;
          triW1[pIdx] = cw1;
          findHint = i0;
          matched = true;
          break;
        }
      }

      if (!matched) {
        findHint = delaunay.find(su, sv, findHint);
        triC0[pIdx] = findHint;
        triC1[pIdx] = findHint;
        triC2[pIdx] = findHint;
        triW0[pIdx] = 1;
        triW1[pIdx] = 0;
      }
    }
  }

  const entry: PreviewCacheEntry = {
    mesh,
    orientation,
    triC0,
    triC1,
    triC2,
    triW0,
    triW1,
  };
  previewMeshCache.set(key, entry);
  return entry;
}

function lerpRgb(
  c0: readonly [number, number, number],
  c1: readonly [number, number, number],
  t: number,
): [number, number, number] {
  const u = clamp(t, 0, 1);
  return [
    c0[0] + (c1[0] - c0[0]) * u,
    c0[1] + (c1[1] - c0[1]) * u,
    c0[2] + (c1[2] - c0[2]) * u,
  ];
}

const COL_DEEP_OCEAN = [0x1d, 0x35, 0x5e] as const;

 // #1d355e
const COL_MID_OCEAN = [0x2b, 0x50, 0x84] as const;

 // #2b5084
const COL_SHALLOW_SHELF = [0x47, 0x7b, 0xb0] as const;

 // #477bb0
export const COL_INLAND_LAKE = [0x3d, 0x74, 0xad] as const;

 // #3d74ad
const COL_LOWLAND_LO = [0x4c, 0xa6, 0x5c] as const;

 // #4ca65c (lush basin / coastal green)
const COL_LOWLAND_HI = [0x98, 0xd1, 0x66] as const;

 // #98d166 (plains yellow-green)
const COL_UPLAND_LO = [0xe4, 0xde, 0x72] as const;

 // #e4de72 (foothill warm yellow)
const COL_UPLAND_HI = [0xf5, 0xb1, 0x58] as const;

 // #f5b158 (upland amber)
const COL_RIDGE_LO = [0xec, 0x74, 0x42] as const;

 // #ec7442 (mountain ridge orange)
const COL_RIDGE_HI = [0xd1, 0x3f, 0x38] as const;

 // #d13f38 (high alpine crimson)
const COL_ALPINE_TOP = [0x99, 0x1b, 0x28] as const;

 // #991b28 (highest summit ruby - never flat white!)

export function sampleHypsometricRamp(elev: number): [number, number, number] {
  if (elev < -1800) {
    return [COL_DEEP_OCEAN[0], COL_DEEP_OCEAN[1], COL_DEEP_OCEAN[2]];
  }
  if (elev < -400) {
    return lerpRgb(COL_DEEP_OCEAN, COL_MID_OCEAN, (elev + 1800) / 1400);
  }
  if (elev < 0) {
    return lerpRgb(COL_MID_OCEAN, COL_SHALLOW_SHELF, (elev + 400) / 400);
  }
  if (elev < 320) {
    return lerpRgb(COL_LOWLAND_LO, COL_LOWLAND_HI, elev / 320);
  }
  if (elev < 950) {
    return lerpRgb(COL_LOWLAND_HI, COL_UPLAND_LO, (elev - 320) / 630);
  }
  if (elev < 1750) {
    return lerpRgb(COL_UPLAND_LO, COL_UPLAND_HI, (elev - 950) / 800);
  }
  if (elev < 2600) {
    return lerpRgb(COL_UPLAND_HI, COL_RIDGE_LO, (elev - 1750) / 850);
  }
  if (elev < 3400) {
    return lerpRgb(COL_RIDGE_LO, COL_RIDGE_HI, (elev - 2600) / 800);
  }
  return lerpRgb(COL_RIDGE_HI, COL_ALPINE_TOP, clamp((elev - 3400) / 900, 0, 1));
}
