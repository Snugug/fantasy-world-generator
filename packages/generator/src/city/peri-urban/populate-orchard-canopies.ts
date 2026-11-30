import { insetConvexPoly, pointInPoly, polygonStats, type VoronoiParcelSeed } from '../cadastral-fields.js';
import { distPointToSegmentSq, type Pt, rectPoly } from '../geom-helpers.js';
import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';
import type { PeriUrbanBeltCollectPassingRoutes } from './collect-passing-routes.js';
import type { PeriUrbanBeltPushCanopy } from './push-canopy.js';
import type { PeriUrbanBeltSettlement } from './settlement.js';
import { clearanceBoxesOf, segsIntersect } from './split-poly-across-segments.js';
import { encodeMeterPolyline, type WallMaterial } from '@fantasy-maps/core';

// 4. Pre-clip & split all valid exterior Voronoi parcel cells across roads, rivers, rails, and walls
// (splitting instead of discarding the non-seed side eliminates empty triangular voids beside roads/pastures!)
export interface ClippedParcel {
  ci: number;
  seed: VoronoiParcelSeed;
  rawClipped: Pt[];
  poly: Pt[];
  stats: ReturnType<typeof polygonStats>;
  ang: number;
  distRiver: number;
  distRoad: number;
  squeezedBetweenRails: boolean;
  orchardCluster: 'A' | 'B' | null;
}
/**
 * Part of `buildPeriUrbanBelt`: `pushExteriorEnclosure`, `populateOrchardCanopies`, `polyPerimeter`, `corridorCount`, `corridorSplitBoxes`, `segmentCrossesCorridor` and what goes with them.
 */
export function periUrbanBeltPopulateOrchardCanopies(
  args: BuildPeriUrbanBeltArgs, settlementPart: PeriUrbanBeltSettlement, collectPassingRoutesPart: PeriUrbanBeltCollectPassingRoutes,
  pushCanopyPart: PeriUrbanBeltPushCanopy,
) {
  const { ctx } = args;
  const { styleIndex } = settlementPart;
  const { corridorSegs, railLines } = collectPassingRoutesPart;
  const { encId, enclosures, fenceMat, pushCanopy } = pushCanopyPart;
  // Emit perimeter wall/hedgerow segments ONLY along exterior edges of a contiguous plot
  // (omitting shared interior borders between adjacent cells of the same orchard/vineyard!)
  const pushExteriorEnclosure = (
    poly: Pt[],
    sameClusterPolys: ReadonlyArray<Pt[]>,
    material: WallMaterial = fenceMat,
  ): void => {
    if (poly.length < 3) return;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      let shared = false;
      for (let oi = 0; oi < sameClusterPolys.length && !shared; oi++) {
        const other = sameClusterPolys[oi]!;
        if (other === poly) continue;
        for (let k = 0; k < other.length; k++) {
          const c = other[k]!;
          const d = other[(k + 1) % other.length]!;
          if (distPointToSegmentSq(mx, my, c[0], c[1], d[0], d[1]) < 42) {
            shared = true;
            break;
          }
        }
      }
      if (!shared) {
        enclosures.push({
          id: encId.now++,
          coords: encodeMeterPolyline([a, b]),
          material,
          thicknessMeters: 1.05,
          enclosureRank: 0,
          minZoom: 7,
          styleIndex,
        });
      }
    }
  };
  // 100% complete orchard tree grid OR edge-to-edge continuous parallel sun-facing vineyard trellises
  // (NO early count cutoff that leaves half the parcel bare!)
  const populateOrchardCanopies = (poly: Pt[], axisRad: number, isTrellis: boolean): void => {
    const canopyInset = insetConvexPoly(poly, isTrellis ? 2.8 : 3.2);
    if (canopyInset.length < 3) return;
    const cStats = polygonStats(canopyInset);
    const cosA = Math.cos(axisRad);
    const sinA = Math.sin(axisRad);

    if (isTrellis) {
      // Project convex polygon into trellis-local (u along row, v across rows) frame and scanline-clip
      // continuous full-length parallel vine rows from edge to edge!
      const localPts: Array<[number, number]> = canopyInset.map((p) => {
        const dx = p[0] - cStats.cx;
        const dy = p[1] - cStats.cy;
        return [dx * cosA + dy * sinA, -dx * sinA + dy * cosA];
      });
      let minV = Infinity;
      let maxV = -Infinity;
      for (const lp of localPts) {
        if (lp[1] < minV) minV = lp[1];
        if (lp[1] > maxV) maxV = lp[1];
      }
      const spanV = maxV - minV;
      if (spanV < 5) return;
      const rowStep = Math.max(6.8, Math.min(9.2, spanV / 16));
      for (let v = minV + rowStep * 0.5; v <= maxV - rowStep * 0.35; v += rowStep) {
        let uMin = Infinity;
        let uMax = -Infinity;
        for (let i = 0; i < localPts.length; i++) {
          const p0 = localPts[i]!;
          const p1 = localPts[(i + 1) % localPts.length]!;
          if ((p0[1] <= v && p1[1] >= v) || (p1[1] <= v && p0[1] >= v)) {
            const dy = p1[1] - p0[1];
            if (Math.abs(dy) < 1e-6) {
              if (p0[0] < uMin) uMin = p0[0];
              if (p0[0] > uMax) uMax = p0[0];
              if (p1[0] < uMin) uMin = p1[0];
              if (p1[0] > uMax) uMax = p1[0];
            } else {
              const t = (v - p0[1]) / dy;
              const u = p0[0] + t * (p1[0] - p0[0]);
              if (u < uMin) uMin = u;
              if (u > uMax) uMax = u;
            }
          }
        }
        const rowLen = uMax - uMin - 1.6;
        if (rowLen >= 5.5) {
          const uMid = (uMin + uMax) * 0.5;
          const wx = cStats.cx + uMid * cosA - v * sinA;
          const wy = cStats.cy + uMid * sinA + v * cosA;
          pushCanopy(rectPoly(rowLen, 3.1, axisRad, wx, wy));
        }
      }
      return;
    }

    // Dense orderly fruit/olive/nut orchard grid filling 100% of the polygon evenly!
    const step = Math.max(9.0, Math.min(13.5, Math.sqrt(cStats.area / 145)));
    const treeR = Math.max(3.6, Math.min(5.1, step * 0.42));
    // Project bounds cleanly in orchard-local frame so every corner of the polygon is scanned
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const p of canopyInset) {
      const dx = p[0] - cStats.cx;
      const dy = p[1] - cStats.cy;
      const u = dx * cosA + dy * sinA;
      const v = -dx * sinA + dy * cosA;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    // Every crown is `regularPoly(6, treeR, axisRad, tx, ty)`: the corner offsets are the same for the whole orchard.
    const crownDx: number[] = [];
    const crownDy: number[] = [];
    const crown: Pt[] = [];
    for (let i = 0; i < 6; i++) {
      const a = axisRad + (i / 6) * Math.PI * 2;
      crownDx.push(Math.cos(a) * treeR);
      crownDy.push(Math.sin(a) * treeR);
      crown.push([0, 0]);
    }
    for (let ly = minV + step * 0.45; ly <= maxV - step * 0.3; ly += step) {
      for (let lx = minU + step * 0.45; lx <= maxU - step * 0.3; lx += step) {
        const tx = cStats.cx + lx * cosA - ly * sinA;
        const ty = cStats.cy + lx * sinA + ly * cosA;
        if (pointInPoly(tx, ty, canopyInset)) {
          for (let i = 0; i < 6; i++) {
            const c = crown[i]!;
            c[0] = tx + crownDx[i]!;
            c[1] = ty + crownDy[i]!;
          }
          pushCanopy(crown);
        }
      }
    }
  };
  // Geometry helpers for splitting corridors without voids, tight rail-wedge checks, and contiguous orchards
  const polyPerimeter = (poly: ReadonlyArray<Pt>): number => {
    let p = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      p += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return p;
  };
  const corridorCount = corridorSegs.length;
  const corridorSplitBoxes = clearanceBoxesOf(corridorSegs);
  // Every corridor segment is put to the crossing test itself: boxes that are apart do not prove
  // that test false when all four points lie on one line to within rounding.
  const segmentCrossesCorridor = (ax: number, ay: number, bx: number, by: number): boolean => {
    for (let i = 0; i < corridorCount; i++) {
      const s = corridorSegs[i]!;
      if (segsIntersect(ax, ay, bx, by, s[0], s[1], s[2], s[3])) return true;
    }
    return false;
  };
  const nearestOnSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): [number, number, number] => {
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    const nx = ax + dx * t;
    const ny = ay + dy * t;
    const ex = px - nx;
    const ey = py - ny;
    return [nx, ny, ex * ex + ey * ey];
  };
  const railProximityInfo = (cx: number, cy: number): { minDist: number; squeezedBetweenTwoRails: boolean } => {
    if (railLines.length === 0) return { minDist: Infinity, squeezedBetweenTwoRails: false };
    const perLine: Array<{ nx: number; ny: number; d: number }> = [];
    let minDist = Infinity;
    for (let li = 0; li < railLines.length; li++) {
      const segs = railLines[li]!;
      let bestSq = Infinity;
      let bnx = 0;
      let bny = 0;
      for (let si = 0; si < segs.length; si++) {
        const s = segs[si]!;
        const [nx, ny, d2] = nearestOnSeg(cx, cy, s[0], s[1], s[2], s[3]);
        if (d2 < bestSq) {
          bestSq = d2;
          bnx = nx;
          bny = ny;
        }
      }
      const d = Math.sqrt(bestSq);
      if (d < minDist) minDist = d;
      if (d < 340) perLine.push({ nx: bnx, ny: bny, d });
    }
    let squeezed = false;
    for (let i = 0; i < perLine.length && !squeezed; i++) {
      const a = perLine[i]!;
      const vax = a.nx - cx;
      const vay = a.ny - cy;
      for (let j = i + 1; j < perLine.length; j++) {
        const b = perLine[j]!;
        if (a.d + b.d >= 340) continue;
        const vbx = b.nx - cx;
        const vby = b.ny - cy;
        const denom = Math.max(1e-4, a.d * b.d);
        const dot = (vax * vbx + vay * vby) / denom;
        // Opposite/bracketing directions => parcel lies squeezed inside the tight V-wedge between 2 rail lines!
        if (dot < 0.30) {
          squeezed = true;
          break;
        }
      }
    }
    return { minDist, squeezedBetweenTwoRails: squeezed };
  };
  const rawPolysAbut = (a: ReadonlyArray<Pt>, b: ReadonlyArray<Pt>, acx: number, acy: number, bcx: number, bcy: number): boolean => {
    if (segmentCrossesCorridor(acx, acy, bcx, bcy)) return false;
    for (let i = 0; i < a.length; i++) {
      const p0 = a[i]!;
      const p1 = a[(i + 1) % a.length]!;
      const mx = (p0[0] + p1[0]) * 0.5;
      const my = (p0[1] + p1[1]) * 0.5;
      for (let k = 0; k < b.length; k++) {
        const q0 = b[k]!;
        const q1 = b[(k + 1) % b.length]!;
        if (distPointToSegmentSq(mx, my, q0[0], q0[1], q1[0], q1[1]) < 64) {
          return true;
        }
      }
    }
    return false;
  };
  const isPolyStrictlyDry = (poly: ReadonlyArray<Pt>, marginM = 6): boolean => {
    if (poly.length < 3) return false;
    const st = polygonStats(poly);
    if (!ctx.isDry(st.cx, st.cy, marginM)) return false;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      if (!ctx.isDry(a[0], a[1], marginM)) return false;
      const mx = (a[0] + b[0]) * 0.5;
      const my = (a[1] + b[1]) * 0.5;
      if (!ctx.isDry(mx, my, marginM)) return false;
      if (!ctx.isDry(a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25, marginM)) return false;
      if (!ctx.isDry(a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75, marginM)) return false;
    }
    return true;
  };
  return {
    corridorSplitBoxes, isPolyStrictlyDry, polyPerimeter, populateOrchardCanopies, pushExteriorEnclosure, railProximityInfo,
    rawPolysAbut, segmentCrossesCorridor,
  };
}

export type PeriUrbanBeltPopulateOrchardCanopies = ReturnType<typeof periUrbanBeltPopulateOrchardCanopies>;
