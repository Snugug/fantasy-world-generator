import type { LineGpuBuffers } from './line-buffer.js';

export const RIVER_TILE_EXTENT = 4096;
export const RIVER_TILE_BUFFER = 1024;
export const RIVER_CLIP_MIN = -RIVER_TILE_BUFFER;
export const RIVER_CLIP_MAX = RIVER_TILE_EXTENT + RIVER_TILE_BUFFER;

export interface RiverPt {
  x: number;
  y: number;
  w: number;
  b: number;
  d: number;
}

/** Allocation-free Liang-Barsky segment clip against `[RIVER_CLIP_MIN, RIVER_CLIP_MAX]^2`. */
export function clipRiverSegInterval(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): [number, number] | null {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;

  // Left: -dx * t <= ax - RIVER_CLIP_MIN
  if (Math.abs(dx) < 1e-12) {
    if (ax < RIVER_CLIP_MIN || ax > RIVER_CLIP_MAX) return null;
  } else {
    const invDx = 1 / dx;
    let tx0 = (RIVER_CLIP_MIN - ax) * invDx;
    let tx1 = (RIVER_CLIP_MAX - ax) * invDx;
    if (tx0 > tx1) {
      const tmp = tx0;
      tx0 = tx1;
      tx1 = tmp;
    }
    if (tx0 > t0) t0 = tx0;
    if (tx1 < t1) t1 = tx1;
    if (t0 > t1) return null;
  }

  if (Math.abs(dy) < 1e-12) {
    if (ay < RIVER_CLIP_MIN || ay > RIVER_CLIP_MAX) return null;
  } else {
    const invDy = 1 / dy;
    let ty0 = (RIVER_CLIP_MIN - ay) * invDy;
    let ty1 = (RIVER_CLIP_MAX - ay) * invDy;
    if (ty0 > ty1) {
      const tmp = ty0;
      ty0 = ty1;
      ty1 = tmp;
    }
    if (ty0 > t0) t0 = ty0;
    if (ty1 < t1) t1 = ty1;
    if (t0 > t1) return null;
  }

  return t1 > t0 + 1e-9 ? [t0, t1] : null;
}

/** Fold-free extruded GPU line mesh builder for continuous per-vertex tapered river runs. */
export class RiverLineMeshBuilder {
  private vertCap = 4096 * 10;
  private vertLen = 0;
  private verts = new Float32Array(this.vertCap);
  private idxCap = 8192;
  private idxLen = 0;
  private indices = new Uint32Array(this.idxCap);
  private vCount = 0;

  private ensureVerts(needed: number): void {
    if (this.vertLen + needed <= this.vertCap) return;
    while (this.vertCap < this.vertLen + needed) this.vertCap *= 2;
    const next = new Float32Array(this.vertCap);
    next.set(this.verts.subarray(0, this.vertLen));
    this.verts = next;
  }

  private ensureIndices(needed: number): void {
    if (this.idxLen + needed <= this.idxCap) return;
    while (this.idxCap < this.idxLen + needed) this.idxCap *= 2;
    const next = new Uint32Array(this.idxCap);
    next.set(this.indices.subarray(0, this.idxLen));
    this.indices = next;
  }

  private emit(
    p: RiverPt,
    ex: number,
    ey: number,
    sideSign: number,
    fid: number,
    cat: number,
  ): number {
    this.ensureVerts(10);
    const idx = this.vCount++;
    this.verts[this.vertLen++] = p.x;
    this.verts[this.vertLen++] = p.y;
    this.verts[this.vertLen++] = ex;
    this.verts[this.vertLen++] = ey;
    this.verts[this.vertLen++] = p.d;
    this.verts[this.vertLen++] = sideSign;
    this.verts[this.vertLen++] = fid;
    this.verts[this.vertLen++] = cat;
    this.verts[this.vertLen++] = p.w;
    this.verts[this.vertLen++] = p.b;
    return idx;
  }

  private tri(a: number, b: number, c: number): void {
    this.ensureIndices(3);
    this.indices[this.idxLen++] = a;
    this.indices[this.idxLen++] = b;
    this.indices[this.idxLen++] = c;
  }

  pushRun(pts: readonly RiverPt[], fid: number, cat: number): void {
    const n = pts.length;
    if (n < 2) return;
    let prevL = -1;
    let prevR = -1;

    for (let i = 0; i < n; i++) {
      const curr = pts[i]!;
      let hasPrev = false;
      let dpX = 0;
      let dpY = 0;
      let lenPrev = Infinity;
      let hasNext = false;
      let dnX = 0;
      let dnY = 0;
      let lenNext = Infinity;

      if (i > 0) {
        const prev = pts[i - 1]!;
        const dx = curr.x - prev.x;
        const dy = curr.y - prev.y;
        lenPrev = Math.sqrt(dx * dx + dy * dy);
        if (lenPrev > 1e-6) {
          dpX = dx / lenPrev;
          dpY = dy / lenPrev;
          hasPrev = true;
        }
      }
      if (i < n - 1) {
        const next = pts[i + 1]!;
        const dx = next.x - curr.x;
        const dy = next.y - curr.y;
        lenNext = Math.sqrt(dx * dx + dy * dy);
        if (lenNext > 1e-6) {
          dnX = dx / lenNext;
          dnY = dy / lenNext;
          hasNext = true;
        }
      }

      const dirDot = hasPrev && hasNext ? dpX * dnX + dpY * dnY : 1;
      const minSeg = Math.min(lenPrev, lenNext);
      if (hasPrev && hasNext && (dirDot < 0.906 || (minSeg < 12 && dirDot < 0.995))) {
        const n1x = -dpY;
        const n1y = dpX;
        const n2x = -dnY;
        const n2y = dnX;
        let nmx = n1x + n2x;
        let nmy = n1y + n2y;
        const nmLen = Math.sqrt(nmx * nmx + nmy * nmy);
        if (nmLen < 1e-4) {
          nmx = dpX;
          nmy = dpY;
        } else {
          nmx /= nmLen;
          nmy /= nmLen;
        }
        const cross = dpX * dnY - dpY * dnX;
        const useCenterBevel = minSeg < 16 || dirDot <= -0.25;

        if (useCenterBevel) {
          const vL1 = this.emit(curr, -n1x, -n1y, -1, fid, cat);
          const vR1 = this.emit(curr, n1x, n1y, 1, fid, cat);
          if (prevL >= 0) {
            this.tri(prevL, prevR, vL1);
            this.tri(prevR, vR1, vL1);
          }
          const vC = this.emit(curr, 0, 0, 0, fid, cat);
          const vL2 = this.emit(curr, -n2x, -n2y, -1, fid, cat);
          const vR2 = this.emit(curr, n2x, n2y, 1, fid, cat);
          if (cross > 0) {
            const vOutM = this.emit(curr, -nmx, -nmy, -1, fid, cat);
            this.tri(vL1, vC, vOutM);
            this.tri(vOutM, vC, vL2);
          } else {
            const vOutM = this.emit(curr, nmx, nmy, 1, fid, cat);
            this.tri(vC, vR1, vOutM);
            this.tri(vC, vOutM, vR2);
          }
          prevL = vL2;
          prevR = vR2;
        } else {
          const miterDot = Math.max(0.55, nmx * n1x + nmy * n1y);
          const innerScale = Math.min(1.4, 1 / miterDot);
          const inX = nmx * innerScale;
          const inY = nmy * innerScale;
          if (cross > 0) {
            const vIn = this.emit(curr, inX, inY, 1, fid, cat);
            const vOut1 = this.emit(curr, -n1x, -n1y, -1, fid, cat);
            const vOutM = this.emit(curr, -nmx, -nmy, -1, fid, cat);
            const vOut2 = this.emit(curr, -n2x, -n2y, -1, fid, cat);
            if (prevL >= 0) {
              this.tri(prevL, prevR, vOut1);
              this.tri(prevR, vIn, vOut1);
            }
            this.tri(vOut1, vIn, vOutM);
            this.tri(vOutM, vIn, vOut2);
            prevL = vOut2;
            prevR = vIn;
          } else {
            const vIn = this.emit(curr, -inX, -inY, -1, fid, cat);
            const vOut1 = this.emit(curr, n1x, n1y, 1, fid, cat);
            const vOutM = this.emit(curr, nmx, nmy, 1, fid, cat);
            const vOut2 = this.emit(curr, n2x, n2y, 1, fid, cat);
            if (prevL >= 0) {
              this.tri(prevL, prevR, vIn);
              this.tri(prevR, vOut1, vIn);
            }
            this.tri(vIn, vOut1, vOutM);
            this.tri(vIn, vOutM, vOut2);
            prevL = vIn;
            prevR = vOut2;
          }
        }
        continue;
      }

      let ex = 0;
      let ey = 0;
      if (!hasPrev && hasNext) {
        ex = -dnY;
        ey = dnX;
      } else if (hasPrev && !hasNext) {
        ex = -dpY;
        ey = dpX;
      } else if (hasPrev && hasNext) {
        const n1x = -dpY;
        const n1y = dpX;
        const n2x = -dnY;
        const n2y = dnX;
        let mx = n1x + n2x;
        let my = n1y + n2y;
        const mLen = Math.sqrt(mx * mx + my * my);
        if (mLen < 1e-4) {
          ex = n1x;
          ey = n1y;
        } else {
          mx /= mLen;
          my /= mLen;
          const dot = Math.max(0.55, mx * n1x + my * n1y);
          const scale = Math.min(1.8, 1 / dot);
          ex = mx * scale;
          ey = my * scale;
        }
      }
      const vL = this.emit(curr, -ex, -ey, -1, fid, cat);
      const vR = this.emit(curr, ex, ey, 1, fid, cat);
      if (prevL >= 0) {
        this.tri(prevL, prevR, vL);
        this.tri(prevR, vR, vL);
      }
      prevL = vL;
      prevR = vR;
    }
  }

  finish(): LineGpuBuffers {
    return {
      vertices: this.vertLen === 0 ? new Float32Array(0) : this.verts.slice(0, this.vertLen),
      indices: this.idxLen === 0 ? new Uint32Array(0) : this.indices.slice(0, this.idxLen),
    };
  }
}
