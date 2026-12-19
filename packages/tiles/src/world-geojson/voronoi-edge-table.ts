import { clamp, isPointOnBounds } from './group-rings-into-polygons.js';
import type { GeoBounds, WorldState } from '@fantasy-maps/core';

export class VoronoiEdgeTable {
  readonly vStride: number;
  private readonly slotOther: Int32Array;
  private readonly slotEdge: Int32Array;
  private overflow: Map<number, number> | null = null;
  private cap: number;
  edgeCount = 0;
  edgeU: Int32Array;
  edgeV: Int32Array;
  edgeLeft: Int32Array;
  edgeRight: Int32Array;

  constructor(vCount: number, cellCount: number) {
    this.vStride = vCount + 1;
    // Flat 4-slot open table per vertex (Voronoi vertices have degree <= 3) avoids 192k Map + 96k Set + 96k tuple allocs.
    this.slotOther = new Int32Array(vCount * 4);
    this.slotOther.fill(-1);
    this.slotEdge = new Int32Array(vCount * 4);
    this.cap = Math.max(64, cellCount * 3 + 256);
    this.edgeU = new Int32Array(this.cap);
    this.edgeV = new Int32Array(this.cap);
    this.edgeLeft = new Int32Array(this.cap);
    this.edgeRight = new Int32Array(this.cap);
  }

  private grow(): void {
    const nextCap = this.cap * 2;
    const nu = new Int32Array(nextCap);
    const nv = new Int32Array(nextCap);
    const nl = new Int32Array(nextCap);
    const nr = new Int32Array(nextCap);
    nu.set(this.edgeU);
    nv.set(this.edgeV);
    nl.set(this.edgeLeft);
    nr.set(this.edgeRight);
    this.edgeU = nu;
    this.edgeV = nv;
    this.edgeLeft = nl;
    this.edgeRight = nr;
    this.cap = nextCap;
  }

  private allocEdge(uMin: number, uMax: number): number {
    if (this.edgeCount === this.cap) this.grow();
    const ei = this.edgeCount++;
    this.edgeU[ei] = uMin;
    this.edgeV[ei] = uMax;
    this.edgeLeft[ei] = -1;
    this.edgeRight[ei] = -1;
    return ei;
  }

  recordHalfEdge(u: number, v: number, cellId: number): void {
    const isForward = u < v;
    const uMin = isForward ? u : v;
    const uMax = isForward ? v : u;
    const base = uMin << 2;
    let ei = -1;
    for (let slot = 0; slot < 4; slot++) {
      const other = this.slotOther[base + slot]!;
      if (other === uMax) {
        ei = this.slotEdge[base + slot]!;
        break;
      }
      if (other === -1) {
        ei = this.allocEdge(uMin, uMax);
        this.slotOther[base + slot] = uMax;
        this.slotEdge[base + slot] = ei;
        break;
      }
    }
    if (ei === -1) {
      const uKey = uMin * this.vStride + uMax;
      if (!this.overflow) this.overflow = new Map();
      const hit = this.overflow.get(uKey);
      if (hit !== undefined) {
        ei = hit;
      } else {
        ei = this.allocEdge(uMin, uMax);
        this.overflow.set(uKey, ei);
      }
    }
    if (isForward) this.edgeLeft[ei] = cellId;
    else this.edgeRight[ei] = cellId;
  }
}

export function collectCcwCellVertices(
  mesh: WorldState['mesh'],
  c: number,
  vids: number[],
): boolean {
  const s = mesh.cellVertexOffsets[c]!;
  const e = mesh.cellVertexOffsets[c + 1]!;
  if (e - s < 3) return false;

  vids.length = 0;
  for (let i = s; i < e; i++) {
    const vid = mesh.cellVertexIds[i]!;
    if (vids.length === 0 || vids[vids.length - 1] !== vid) {
      vids.push(vid);
    }
  }
  while (vids.length >= 2 && vids[0] === vids[vids.length - 1]) {
    vids.pop();
  }
  if (vids.length < 3) return false;

  let area2 = 0;
  for (let i = 0, len = vids.length, j = len - 1; i < len; j = i++) {
    const vj = vids[j]!;
    const vi = vids[i]!;
    area2 +=
      mesh.vertexLon[vj]! * mesh.vertexLat[vi]! - mesh.vertexLon[vi]! * mesh.vertexLat[vj]!;
  }
  if (area2 < 0) vids.reverse();
  return true;
}

export function displaceShorelineVertices(
  mesh: WorldState['mesh'],
  bounds: GeoBounds,
  touchesDryLand: Uint8Array,
  sumWaterLon: Float64Array,
  sumWaterLat: Float64Array,
  waterCnt: Uint16Array,
): { dispLon: Float64Array; dispLat: Float64Array; onMapBound: Uint8Array } {
  const vCount = mesh.vertexCount;
  const epsLon = Math.max(1e-5, (bounds.maxLon - bounds.minLon) * 1e-4);
  const epsLat = Math.max(1e-5, (bounds.maxLat - bounds.minLat) * 1e-4);
  const dispLon = Float64Array.from(mesh.vertexLon);
  const dispLat = Float64Array.from(mesh.vertexLat);
  const onMapBound = new Uint8Array(vCount);

  for (let v = 0; v < vCount; v++) {
    const vx = dispLon[v]!;
    const vy = dispLat[v]!;
    if (isPointOnBounds(vx, vy, bounds, epsLon, epsLat)) {
      onMapBound[v] = 1;
      continue;
    }
    // Push ocean-shoreline vertices slightly outward into adjacent ocean cells (homothetic 36% < 50%
    // so opposite shores can never cross!) to guarantee 100% biome/polity coverage on rounded fractal headlands.
    // Land-to-lake vertices stay unshifted because lake cells inherit continuous shore fill underneath `lakes`.
    const wc = waterCnt[v]!;
    if (touchesDryLand[v] === 1 && wc > 0) {
      const wx = sumWaterLon[v]! / wc;
      const wy = sumWaterLat[v]! / wc;
      dispLon[v] = clamp(vx + (wx - vx) * 0.36, bounds.minLon, bounds.maxLon);
      dispLat[v] = clamp(vy + (wy - vy) * 0.36, bounds.minLat, bounds.maxLat);
    }
  }
  return { dispLon, dispLat, onMapBound };
}
