import type { LineGpuBuffers } from './line-buffer.js';

const MAX_MITER_LENGTH = 2.5;
const FLOATS_PER_VERTEX = 10;

/** Growable vertex and index buffers of extruded lines; `fid` and `cat` are written into every vertex. */
export class LineMeshWriter {
  private vertCap = 256 * FLOATS_PER_VERTEX;
  private vertLen = 0;
  private verts = new Float32Array(this.vertCap);
  private idxCap = 512;
  private idxLen = 0;
  private indices = new Uint32Array(this.idxCap);
  private vCount = 0;
  /** Feature id and category of the vertices being written. */
  fid = 0;
  cat = 0;

  /** Adds a vertex at (`x`, `y`) extruded along (`ex`, `ey`) and returns its index. */
  vertex(x: number, y: number, ex: number, ey: number, dist: number, sideSign: number, vA: number, vB: number): number {
    if (this.vertLen + FLOATS_PER_VERTEX > this.vertCap) {
      while (this.vertCap < this.vertLen + FLOATS_PER_VERTEX) this.vertCap *= 2;
      const next = new Float32Array(this.vertCap);
      next.set(this.verts.subarray(0, this.vertLen));
      this.verts = next;
    }
    const verts = this.verts;
    const idx = this.vCount++;
    verts[this.vertLen++] = x;
    verts[this.vertLen++] = y;
    verts[this.vertLen++] = ex;
    verts[this.vertLen++] = ey;
    verts[this.vertLen++] = dist;
    verts[this.vertLen++] = sideSign;
    verts[this.vertLen++] = this.fid;
    verts[this.vertLen++] = this.cat;
    verts[this.vertLen++] = vA;
    verts[this.vertLen++] = vB;
    return idx;
  }

  /** Adds the triangle of vertices `a`, `b`, `c`. */
  triangle(a: number, b: number, c: number): void {
    if (this.idxLen + 3 > this.idxCap) {
      while (this.idxCap < this.idxLen + 3) this.idxCap *= 2;
      const next = new Uint32Array(this.idxCap);
      next.set(this.indices.subarray(0, this.idxLen));
      this.indices = next;
    }
    this.indices[this.idxLen++] = a;
    this.indices[this.idxLen++] = b;
    this.indices[this.idxLen++] = c;
  }

  /** The buffers written so far, cut to size. */
  finish(): LineGpuBuffers {
    return {
      vertices: this.vertLen === 0 ? new Float32Array(0) : this.verts.slice(0, this.vertLen),
      indices: this.idxLen === 0 ? new Uint32Array(0) : this.indices.slice(0, this.idxLen),
    };
  }
}

/**
 * Where the extrusion of one polyline stands: the strip's last vertex pair, the distance run, and
 * the point being extruded with the unit directions of the segments into and out of it. One cursor
 * is reused for every point (nothing is allocated per point).
 */
export interface LineStripCursor {
  /** The last left/right vertex pair of the strip, -1 before the first. */
  prevLeftV: number;
  prevRightV: number;
  /** Distance along the (deduplicated) polyline to the current point. */
  localDist: number;
  cx: number;
  cy: number;
  hasPrev: boolean;
  dpX: number;
  dpY: number;
  lenPrev: number;
  hasNext: boolean;
  dnX: number;
  dnY: number;
  lenNext: number;
  /** Distance along the whole (unclipped) line, for repeating patterns. */
  distAlong: number;
  /** The current point's scalarA and scalarB vertex attributes. */
  scalarA: number;
  scalarB: number;
}

export function createLineStripCursor(): LineStripCursor {
  return {
    prevLeftV: -1,
    prevRightV: -1,
    localDist: 0,
    cx: 0,
    cy: 0,
    hasPrev: false,
    dpX: 0,
    dpY: 0,
    lenPrev: Infinity,
    hasNext: false,
    dnX: 0,
    dnY: 0,
    lenNext: Infinity,
    distAlong: 0,
    scalarA: 0,
    scalarB: 0,
  };
}

/** Moves the cursor to point `i` of `pts` (of `pLen` points), measuring the segments either side of it. */
export function moveCursorToPoint(c: LineStripCursor, pts: ReadonlyArray<[number, number]>, i: number, pLen: number, startDist: number): void {
  const curr = pts[i]!;
  const cx = curr[0];
  const cy = curr[1];
  c.cx = cx;
  c.cy = cy;
  c.hasPrev = false;
  c.dpX = 0;
  c.dpY = 0;
  c.lenPrev = Infinity;
  c.hasNext = false;
  c.dnX = 0;
  c.dnY = 0;
  c.lenNext = Infinity;

  if (i > 0) {
    const prev = pts[i - 1]!;
    const dx = cx - prev[0];
    const dy = cy - prev[1];
    const l = Math.sqrt(dx * dx + dy * dy);
    c.lenPrev = l;
    c.localDist += l;
    const invL = l > 0 ? 1 / l : 1;
    c.dpX = dx * invL;
    c.dpY = dy * invL;
    c.hasPrev = true;
  }
  c.distAlong = startDist + c.localDist;
  if (i < pLen - 1) {
    const next = pts[i + 1]!;
    const dx = next[0] - cx;
    const dy = next[1] - cy;
    const l = Math.sqrt(dx * dx + dy * dy);
    c.lenNext = l;
    const invL = l > 0 ? 1 / l : 1;
    c.dnX = dx * invL;
    c.dnY = dy * invL;
    c.hasNext = true;
  }
}

/**
 * A join on short segments (e.g. dense fractal lake rings at z8..z9) or acute reversals: the
 * incoming and outgoing quads are disconnected at perpendicular normals with a center-anchored
 * round fan so extruded triangles can NEVER invert into bowties at any line width. (`nmx`, `nmy`)
 * is the unit bisector of the two normals; `cross` > 0 is a CCW turn.
 */
function emitCenterBevelJoin(w: LineMeshWriter, c: LineStripCursor, nmx: number, nmy: number, cross: number): void {
  const { cx, cy, distAlong, scalarA, scalarB } = c;
  const n1x = -c.dpY;
  const n1y = c.dpX;
  const n2x = -c.dnY;
  const n2y = c.dnX;
  const vL1 = w.vertex(cx, cy, -n1x, -n1y, distAlong, -1, scalarA, scalarB);
  const vR1 = w.vertex(cx, cy, n1x, n1y, distAlong, 1, scalarA, scalarB);
  if (c.prevLeftV >= 0) {
    w.triangle(c.prevLeftV, c.prevRightV, vL1);
    w.triangle(c.prevRightV, vR1, vL1);
  }
  const vC = w.vertex(cx, cy, 0, 0, distAlong, 0, scalarA, scalarB);
  const vL2 = w.vertex(cx, cy, -n2x, -n2y, distAlong, -1, scalarA, scalarB);
  const vR2 = w.vertex(cx, cy, n2x, n2y, distAlong, 1, scalarA, scalarB);
  if (cross > 0) {
    const vOutM = w.vertex(cx, cy, -nmx, -nmy, distAlong, -1, scalarA, scalarB);
    w.triangle(vL1, vC, vOutM);
    w.triangle(vOutM, vC, vL2);
  } else {
    const vOutM = w.vertex(cx, cy, nmx, nmy, distAlong, 1, scalarA, scalarB);
    w.triangle(vC, vR1, vOutM);
    w.triangle(vC, vOutM, vR2);
  }
  c.prevLeftV = vL2;
  c.prevRightV = vR2;
}

/** A fold-free 2-segment round join: the inner corner is one (limited) miter vertex, the outer bend three. */
function emitRoundedOuterJoin(w: LineMeshWriter, c: LineStripCursor, nmx: number, nmy: number, cross: number): void {
  const { cx, cy, distAlong, scalarA, scalarB } = c;
  const n1x = -c.dpY;
  const n1y = c.dpX;
  const n2x = -c.dnY;
  const n2y = c.dnX;
  const miterDot = Math.max(0.55, nmx * n1x + nmy * n1y);
  const innerScale = Math.min(1.4, 1 / miterDot);
  const inX = nmx * innerScale;
  const inY = nmy * innerScale;

  if (cross > 0) {
    // CCW turn: right (+n) is inner corner, left (-n) is outer bend
    const vIn = w.vertex(cx, cy, inX, inY, distAlong, 1, scalarA, scalarB);
    const vOut1 = w.vertex(cx, cy, -n1x, -n1y, distAlong, -1, scalarA, scalarB);
    const vOutM = w.vertex(cx, cy, -nmx, -nmy, distAlong, -1, scalarA, scalarB);
    const vOut2 = w.vertex(cx, cy, -n2x, -n2y, distAlong, -1, scalarA, scalarB);
    if (c.prevLeftV >= 0) {
      w.triangle(c.prevLeftV, c.prevRightV, vOut1);
      w.triangle(c.prevRightV, vIn, vOut1);
    }
    w.triangle(vOut1, vIn, vOutM);
    w.triangle(vOutM, vIn, vOut2);
    c.prevLeftV = vOut2;
    c.prevRightV = vIn;
  } else {
    // CW turn: left (-n) is inner corner, right (+n) is outer bend
    const vIn = w.vertex(cx, cy, -inX, -inY, distAlong, -1, scalarA, scalarB);
    const vOut1 = w.vertex(cx, cy, n1x, n1y, distAlong, 1, scalarA, scalarB);
    const vOutM = w.vertex(cx, cy, nmx, nmy, distAlong, 1, scalarA, scalarB);
    const vOut2 = w.vertex(cx, cy, n2x, n2y, distAlong, 1, scalarA, scalarB);
    if (c.prevLeftV >= 0) {
      w.triangle(c.prevLeftV, c.prevRightV, vIn);
      w.triangle(c.prevRightV, vOut1, vIn);
    }
    w.triangle(vIn, vOut1, vOutM);
    w.triangle(vIn, vOutM, vOut2);
    c.prevLeftV = vIn;
    c.prevRightV = vOut2;
  }
}

/** A turn too sharp for a plain miter (`dirDot` the cosine of the turn, `minSegLen` the shorter segment beside it). */
function emitTurnJoin(w: LineMeshWriter, c: LineStripCursor, dirDot: number, minSegLen: number): void {
  const { dnX, dnY, dpX, dpY } = c;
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
  const useCenterBevel = (minSegLen < 16 && dirDot < 0.94) || dirDot <= -0.25;
  if (useCenterBevel) emitCenterBevelJoin(w, c, nmx, nmy, cross);
  else emitRoundedOuterJoin(w, c, nmx, nmy, cross);
}

/** A line end or a gentle turn: one vertex pair, mitered (up to `MAX_MITER_LENGTH`) where the line turns. */
function emitMiteredPair(w: LineMeshWriter, c: LineStripCursor): void {
  const { cx, cy, distAlong, dnX, dnY, dpX, dpY, hasNext, hasPrev, scalarA, scalarB } = c;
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
      const dot = Math.max(1 / MAX_MITER_LENGTH, mx * n1x + my * n1y);
      const scale = Math.min(MAX_MITER_LENGTH, 1 / dot);
      ex = mx * scale;
      ey = my * scale;
    }
  }

  const vL = w.vertex(cx, cy, -ex, -ey, distAlong, -1, scalarA, scalarB);
  const vR = w.vertex(cx, cy, ex, ey, distAlong, 1, scalarA, scalarB);
  if (c.prevLeftV >= 0) {
    w.triangle(c.prevLeftV, c.prevRightV, vL);
    w.triangle(c.prevRightV, vR, vL);
  }
  c.prevLeftV = vL;
  c.prevRightV = vR;
}

/** Extrudes the strip through the cursor's point, joining it to the strip so far. */
export function emitStripPoint(w: LineMeshWriter, c: LineStripCursor): void {
  const dirDot = c.hasPrev && c.hasNext ? c.dpX * c.dnX + c.dpY * c.dnY : 1;
  const minSegLen = Math.min(c.lenPrev, c.lenNext);
  // Apply fold-free bevel / 2-segment round joins whenever turning > 25 deg
  // (or on dense fractal segments < 12 tu turning > 15 deg where sharp miters would fold).
  if (c.hasPrev && c.hasNext && (dirDot < 0.906 || (minSegLen < 12 && dirDot < 0.966))) {
    emitTurnJoin(w, c, dirDot, minSegLen);
  } else {
    emitMiteredPair(w, c);
  }
}
