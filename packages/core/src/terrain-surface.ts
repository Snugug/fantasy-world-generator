import type { WorldState } from './world-state.js';

/**
 * The ground between cell centres: the one surface the map's relief is drawn from and the railway's
 * grades are measured on (owner, 2026-11-20: grades must be what the map shows). Each cell carries
 * its elevation and a limited slope; a point is blended from the three cells of the Delaunay
 * triangle around it. The triangulation itself is the caller's (the tiles add rings of points
 * outside the map; the generator uses the cells alone), so this module needs no geometry library.
 */

/** A Delaunay triangulation as d3-delaunay exposes it. */
export interface SurfaceTriangulation {
  readonly triangles: ArrayLike<number>;
  readonly halfedges: ArrayLike<number>;
  find(x: number, y: number, i?: number): number;
}

/**
 * Each cell's elevation slope (metres per degree of lon and lat): a least-squares plane through its
 * neighbours, damped, and limited so the plane never overshoots a neighbour at the midpoint toward
 * it (a Barth–Jespersen limiter: no invented peaks or pits between cells). A land cell treats a sea
 * neighbour as near sea level, and the other way round, so coasts do not pull slopes steep.
 */
export function computeCellElevationGradients(state: WorldState): { gradLon: Float32Array; gradLat: Float32Array } {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const gradLon = new Float32Array(n);
  const gradLat = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const lon = mesh.cellLon[c]!;
    const lat = mesh.cellLat[c]!;
    const h0 = cells.elevationMeters[c]!;
    const isLand0 = h0 >= 0;
    const ns = mesh.cellNeighborOffsets[c]!;
    const ne = mesh.cellNeighborOffsets[c + 1]!;

    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    let sxz = 0;
    let syz = 0;
    let minDh = 0;
    let maxDh = 0;
    let count = 0;

    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const dx = mesh.cellLon[nb]! - lon;
      const dy = mesh.cellLat[nb]! - lat;
      const d2 = dx * dx + dy * dy;
      if (d2 < 1e-12) continue;

      const hNbRaw = cells.elevationMeters[nb]!;
      let hNb = hNbRaw;
      if (isLand0 && hNbRaw < 0) {
        hNb = Math.max(-12, hNbRaw * 0.04);
      } else if (!isLand0 && hNbRaw >= 0) {
        hNb = Math.min(12, hNbRaw * 0.04);
      }

      const dh = hNb - h0;
      if (dh < minDh) minDh = dh;
      if (dh > maxDh) maxDh = dh;

      const w = 1 / Math.max(1e-6, d2);
      sxx += w * dx * dx;
      sxy += w * dx * dy;
      syy += w * dy * dy;
      sxz += w * dx * dh;
      syz += w * dy * dh;
      count++;
    }

    const det = sxx * syy - sxy * sxy;
    if (count >= 2 && det > 1e-12) {
      const gx = ((syy * sxz - sxy * syz) / det) * 0.8;
      const gy = ((sxx * syz - sxy * sxz) / det) * 0.8;

      let alpha = 1;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const mx = (mesh.cellLon[nb]! - lon) * 0.5;
        const my = (mesh.cellLat[nb]! - lat) * 0.5;
        const delta = gx * mx + gy * my;
        if (delta > maxDh && delta > 1e-9) {
          alpha = Math.min(alpha, maxDh / delta);
        } else if (delta < minDh && delta < -1e-9) {
          alpha = Math.min(alpha, minDh / delta);
        }
      }

      gradLon[c] = gx * alpha;
      gradLat[c] = gy * alpha;
    }
  }
  return { gradLon, gradLat };
}

/** Barycentric weights of (px, py) in triangle a, b, c of `pts` (x, y pairs). */
export function surfaceBarycentric(pts: ArrayLike<number>, a: number, b: number, c: number, px: number, py: number): [number, number, number] {
  const ax = pts[a * 2]!;
  const ay = pts[a * 2 + 1]!;
  const v0x = pts[b * 2]! - ax;
  const v0y = pts[b * 2 + 1]! - ay;
  const v1x = pts[c * 2]! - ax;
  const v1y = pts[c * 2 + 1]! - ay;
  const den = v0x * v1y - v1x * v0y;
  if (Math.abs(den) <= 1e-18) return [-1, -1, -1];
  const v2x = px - ax;
  const v2y = py - ay;
  const invDen = 1 / den;
  const wb = (v2x * v1y - v1x * v2y) * invDen;
  const wc = (v0x * v2y - v2x * v0y) * invDen;
  const wa = 1 - wb - wc;
  return [wa, wb, wc];
}

/** A walker over a triangulation that remembers where it last was (queries along a line are near each other). */
export interface SurfaceLocator {
  readonly pts: ArrayLike<number>;
  readonly delaunay: SurfaceTriangulation;
  /** A triangle each site starts, for seeding a walk. */
  readonly siteStartTri: Int32Array;
  lastCell: number;
  lastTri: number;
}

/** The first triangle of each site in `delaunay`. */
export function siteStartTriangles(delaunay: SurfaceTriangulation, siteCount: number): Int32Array {
  const out = new Int32Array(siteCount).fill(-1);
  const triangles = delaunay.triangles;
  for (let e = 0; e < triangles.length; e++) {
    const v = triangles[e]!;
    if (out[v] === -1) out[v] = (e / 3) | 0;
  }
  return out;
}

/** The triangle around (lon, lat) and its barycentric weights, or null outside the triangulation. */
export function findSurfaceTriangle(loc: SurfaceLocator, lon: number, lat: number): [number, number, number, number, number, number] | null {
  const { pts, delaunay } = loc;
  const { triangles, halfedges } = delaunay;
  const triCount = (triangles.length / 3) | 0;
  if (triCount === 0) return null;

  const tryWalk = (startTri: number, maxSteps: number): [number, number, number, number, number, number] | null => {
    let curTri = startTri;
    let prevTri = -1;
    for (let step = 0; step < maxSteps; step++) {
      const e0 = curTri * 3;
      const a = triangles[e0]!;
      const b = triangles[e0 + 1]!;
      const c = triangles[e0 + 2]!;
      const [wa, wb, wc] = surfaceBarycentric(pts, a, b, c, lon, lat);
      if (wa >= -1e-6 && wb >= -1e-6 && wc >= -1e-6) {
        loc.lastTri = curTri;
        return [a, b, c, wa, wb, wc];
      }
      // Half-edge e0 connects a->b (opp c), e0+1 connects b->c (opp a), e0+2 connects c->a (opp b)
      let bestCoord = 0;
      let bestHalfedge = -1;
      const checkExit = (coord: number, heIdx: number): void => {
        if (coord < bestCoord) {
          const opp = halfedges[heIdx]!;
          if (opp >= 0) {
            const nxtTri = (opp / 3) | 0;
            if (nxtTri !== prevTri) {
              bestCoord = coord;
              bestHalfedge = opp;
            }
          }
        }
      };
      checkExit(wa, e0 + 1);
      checkExit(wb, e0 + 2);
      checkExit(wc, e0);
      if (bestHalfedge < 0) {
        if (wa >= -1e-3 && wb >= -1e-3 && wc >= -1e-3) {
          loc.lastTri = curTri;
          return [a, b, c, wa, wb, wc];
        }
        return null;
      }
      prevTri = curTri;
      curTri = (bestHalfedge / 3) | 0;
    }
    return null;
  };

  if (loc.lastTri >= 0 && loc.lastTri < triCount) {
    const fastHit = tryWalk(loc.lastTri, 6);
    if (fastHit) return fastHit;
  }
  const c0 = loc.delaunay.find(lon, lat, loc.lastCell);
  loc.lastCell = c0;
  const seedTri = loc.siteStartTri[c0]!;
  if (seedTri >= 0) {
    const seededHit = tryWalk(seedTri, 32);
    if (seededHit) return seededHit;
  }
  return null;
}

function smoothstep01(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * Elevation at (lon, lat) inside triangle a, b, c (raw barycentric weights wa, wb, wc): each
 * corner's plane (its elevation and slope) blended with smoothstep weights, with land kept above sea
 * level across a triangle that is mostly land (the coastal shelf).
 */
export function surfaceElevationInTriangle(
  pts: ArrayLike<number>,
  elev: ArrayLike<number>,
  gradLon: ArrayLike<number>,
  gradLat: ArrayLike<number>,
  a: number,
  b: number,
  c: number,
  rawWa: number,
  rawWb: number,
  rawWc: number,
  lon: number,
  lat: number,
): number {
  const cwa = Math.max(0, rawWa);
  const cwb = Math.max(0, rawWb);
  const cwc = Math.max(0, rawWc);
  const wSum = Math.max(1e-12, cwa + cwb + cwc);
  const wa = cwa / wSum;
  const wb = cwb / wSum;
  const wc = cwc / wSum;

  const sa = wa * wa * (3 - 2 * wa);
  const sb = wb * wb * (3 - 2 * wb);
  const sc = wc * wc * (3 - 2 * wc);
  const sSum = Math.max(1e-12, sa + sb + sc);

  const elevA = elev[a]!;
  const elevB = elev[b]!;
  const elevC = elev[c]!;

  const ha = elevA + gradLon[a]! * (lon - pts[a * 2]!) + gradLat[a]! * (lat - pts[a * 2 + 1]!);
  const hb = elevB + gradLon[b]! * (lon - pts[b * 2]!) + gradLat[b]! * (lat - pts[b * 2 + 1]!);
  const hc = elevC + gradLon[c]! * (lon - pts[c * 2]!) + gradLat[c]! * (lat - pts[c * 2 + 1]!);

  const rawElev = (sa * ha + sb * hb + sc * hc) / sSum;

  // Smooth coastal land-shelf preservation across mixed land/ocean triangles
  const landWeightSum = (elevA >= 0 ? wa : 0) + (elevB >= 0 ? wb : 0) + (elevC >= 0 ? wc : 0);
  if (landWeightSum > 0.3) {
    const landNumer = (elevA >= 0 ? sa * Math.max(0, ha) : 0) + (elevB >= 0 ? sb * Math.max(0, hb) : 0) + (elevC >= 0 ? sc * Math.max(0, hc) : 0);
    const landDenom = (elevA >= 0 ? sa : 0) + (elevB >= 0 ? sb : 0) + (elevC >= 0 ? sc : 0);
    const landPlaneAvg = landDenom > 1e-12 ? landNumer / landDenom : 0;
    const coastalFloor = landWeightSum > 0.42 ? landPlaneAvg * ((landWeightSum - 0.42) / 0.58) : 0;
    const shelfBlend = smoothstep01((landWeightSum - 0.3) / 0.16);
    const targetLandElev = Math.max(coastalFloor, rawElev);
    return rawElev + (targetLandElev - rawElev) * shelfBlend;
  }
  return rawElev;
}

/** Each cell's reach for the smooth ground: this many times the distance to its farthest neighbour. */
const GROUND_REACH_FACTOR = 1.1;
/** Rings of neighbours around the nearest cell searched for cells whose reach covers a point. */
const GROUND_CANDIDATE_RINGS = 3;

/** Per-cell data of the smooth ground: slopes (see computeCellElevationGradients) and reach (degrees). */
export interface GroundField {
  gradLon: Float32Array;
  gradLat: Float32Array;
  reach: Float32Array;
}

export function computeGroundField(state: WorldState): GroundField {
  const { mesh } = state;
  const { gradLon, gradLat } = computeCellElevationGradients(state);
  const reach = new Float32Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    let far = 0;
    for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      far = Math.max(far, Math.hypot(mesh.cellLon[nb]! - mesh.cellLon[c]!, mesh.cellLat[nb]! - mesh.cellLat[c]!));
    }
    reach[c] = Math.max(1e-6, far * GROUND_REACH_FACTOR);
  }
  return { gradLon, gradLat, reach };
}

/**
 * For each nearest cell, the cells searched around it (see smoothGroundElevation), in the order they
 * are summed, packed into a single compact interleaved Float32Array (stride 7:
 * [slack, lon, lat, reach, elev, gradLon, gradLat]) for minimal allocations and L1 cache locality.
 */
export const GROUND_CAND_STRIDE = 7;

export interface GroundCandidates {
  ids: Int32Array;
  count: number;
  /** Interleaved stride-7: [slack, lon, lat, reach, elev, gradLon, gradLat]. */
  data: Float32Array;
}
const groundCandidates = new WeakMap<GroundField, Array<GroundCandidates | undefined>>();

export function getGroundCandidatesTable(
  state: WorldState,
  field: GroundField,
): Array<GroundCandidates | undefined> {
  let all = groundCandidates.get(field);
  if (!all) groundCandidates.set(field, (all = new Array<GroundCandidates | undefined>(state.mesh.cellCount)));
  return all;
}

export function groundCandidatesOf(
  state: WorldState,
  field: GroundField,
  nearestCell: number,
  table?: Array<GroundCandidates | undefined>,
): GroundCandidates {
  const all = table ?? getGroundCandidatesTable(state, field);
  const had = all[nearestCell];
  if (had) return had;
  const { mesh, cells } = state;
  const seen = new Set<number>([nearestCell]);
  let ring = [nearestCell];
  // Every cell whose reach can cover the point, whichever cell it lies nearest: the same set from
  // either side of a cell edge, so the ground has no step there.
  for (let r = 0; r < GROUND_CANDIDATE_RINGS; r++) {
    const next: number[] = [];
    for (const c of ring) {
      for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (!seen.has(nb)) {
          seen.add(nb);
          next.push(nb);
        }
      }
    }
    ring = next;
  }
  const ids = Int32Array.from(seen);
  const len = ids.length;
  const data = new Float32Array(len * GROUND_CAND_STRIDE);
  const nearLon = mesh.cellLon[nearestCell]!;
  const nearLat = mesh.cellLat[nearestCell]!;
  for (let k = 0; k < len; k++) {
    const c = ids[k]!;
    const cx = mesh.cellLon[c]!;
    const cy = mesh.cellLat[c]!;
    const R = field.reach[c]!;
    const apart = Math.hypot(cx - nearLon, cy - nearLat);
    const x = apart - R * 1.000001;
    const base = k * GROUND_CAND_STRIDE;
    data[base] = x - Math.abs(x) * 1e-6 - 1e-9;
    data[base + 1] = cx;
    data[base + 2] = cy;
    data[base + 3] = R;
    data[base + 4] = cells.elevationMeters[c]!;
    data[base + 5] = field.gradLon[c]!;
    data[base + 6] = field.gradLat[c]!;
  }
  const list: GroundCandidates = { ids, count: len, data };
  all[nearestCell] = list;
  return list;
}

/**
 * Exact subset of `candidates` whose reach disks intersect `[minLon, maxLon] x [minLat, maxLat]`,
 * preserving summation order so floating-point results remain identical.
 */
export function filterGroundCandidatesForBox(
  cands: GroundCandidates,
  minLon: number,
  maxLon: number,
  minLat: number,
  maxLat: number,
): GroundCandidates {
  const len = cands.count;
  const src = cands.data;
  let kept = 0;
  const keepIdx = new Int32Array(len);
  for (let k = 0; k < len; k++) {
    const base = k * GROUND_CAND_STRIDE;
    const cx = src[base + 1]!;
    const cy = src[base + 2]!;
    const R = src[base + 3]!;
    const bx = cx < minLon ? minLon : cx > maxLon ? maxLon : cx;
    const by = cy < minLat ? minLat : cy > maxLat ? maxLat : cy;
    const dx = cx - bx;
    const dy = cy - by;
    if (dx * dx + dy * dy <= R * R * 1.000001) {
      keepIdx[kept++] = k;
    }
  }
  if (kept === len) return cands;
  const ids = new Int32Array(kept);
  const data = new Float32Array(kept * GROUND_CAND_STRIDE);
  for (let i = 0; i < kept; i++) {
    const k = keepIdx[i]!;
    ids[i] = cands.ids[k]!;
    const sBase = k * GROUND_CAND_STRIDE;
    const dBase = i * GROUND_CAND_STRIDE;
    data[dBase] = src[sBase]!;
    data[dBase + 1] = src[sBase + 1]!;
    data[dBase + 2] = src[sBase + 2]!;
    data[dBase + 3] = src[sBase + 3]!;
    data[dBase + 4] = src[sBase + 4]!;
    data[dBase + 5] = src[sBase + 5]!;
    data[dBase + 6] = src[sBase + 6]!;
  }
  return { ids, count: kept, data };
}

/** Evaluates smooth ground elevation from pre-packed candidates (identical to `smoothGroundElevation`). */
export function smoothGroundElevationWithCandidates(
  candidates: GroundCandidates,
  nearLon: number,
  nearLat: number,
  nearElev: number,
  lon: number,
  lat: number,
): number {
  const data = candidates.data;
  const end = candidates.count * GROUND_CAND_STRIDE;
  const nearDx = lon - nearLon;
  const nearDy = lat - nearLat;
  const nearD = Math.sqrt(nearDx * nearDx + nearDy * nearDy) * 1.000001 + 1e-9;
  let wSum = 0;
  let hSum = 0;
  let landW = 0;
  let landH = 0;
  for (let base = 0; base < end; base += GROUND_CAND_STRIDE) {
    if (data[base]! > nearD) continue;
    const dx = lon - data[base + 1]!;
    const dy = lat - data[base + 2]!;
    const R = data[base + 3]!;
    const d2 = dx * dx + dy * dy;
    if (d2 > R * R * 1.000001) continue;
    const d = Math.sqrt(d2);
    const h0 = data[base + 4]!;
    if (d < 1e-9) return h0;
    if (d >= R) continue;
    const t = (R - d) / (R * d);
    const w = t * t;
    const plane = h0 + data[base + 5]! * dx + data[base + 6]! * dy;
    wSum += w;
    hSum += w * plane;
    if (h0 >= 0) {
      landW += w;
      landH += w * (plane > 0 ? plane : 0);
    }
  }
  if (wSum <= 0) return nearElev;
  const raw = hSum / wSum;
  const landShare = landW / wSum;
  if (landShare <= 0.12) return raw;
  const landAvg = landW > 0 ? landH / landW : 0;
  const coastalFloor = landShare > 0.36 ? landAvg * ((landShare - 0.36) / 0.64) : 0;
  const shelfBlend = smoothstep01((landShare - 0.12) / 0.08);
  return raw + (Math.max(coastalFloor, raw) - raw) * shelfBlend;
}

/**
 * Elevation of the ground at (lon, lat), metres: Renka's modified Shepard method. Each cell within
 * GROUND_CANDIDATE_RINGS rings of `nearestCell` contributes its plane (elevation and limited slope) with the
 * Franke–Little weight ((R − d)₊ / (R·d))², R its own reach, so the ground passes through every
 * cell's elevation, is smooth everywhere, and has no triangle facets or starbursts (owner,
 * 2026-11-20: the relief must show what is really there). Land stays above sea level where the
 * nearby cells are mostly land (the coastal shelf).
 */
export function smoothGroundElevation(state: WorldState, field: GroundField, nearestCell: number, lon: number, lat: number): number {
  const { mesh, cells } = state;
  const candidates = groundCandidatesOf(state, field, nearestCell);
  return smoothGroundElevationWithCandidates(
    candidates,
    mesh.cellLon[nearestCell]!,
    mesh.cellLat[nearestCell]!,
    cells.elevationMeters[nearestCell]!,
    lon,
    lat,
  );
}
