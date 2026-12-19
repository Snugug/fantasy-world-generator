import type { Pt2 } from './clip-polygon-to-rect.js';
import { boxesNear, type IndexedTrack, sampleTrackAt } from './station-trackwork-geom.js';

const SLEEPER_PITCH_M = 1.62;
const SLEEPER_HALF_LEN_M = 1.161;
const TIMBER_EXTEND_MAX_M = 2.60;

/**
 * Widens a sleeper's lateral span `span` ([min, max] metres across the track, at point `pt` with
 * track direction (`tx`, `ty`)) to reach under every track of `lowerNear` passing within
 * `TIMBER_EXTEND_MAX_M` of it there. Returns whether any did.
 */
function extendSleeperUnderTracks(span: [number, number], lowerNear: readonly IndexedTrack[], pt: Pt2, tx: number, ty: number): boolean {
  const nx = -ty;
  const ny = tx;
  let extended = false;
  for (let li = 0; li < lowerNear.length; li++) {
    const tj = lowerNear[li]!;
    for (let si = 0; si + 1 < tj.pts.length; si++) {
      const a = tj.pts[si]!;
      const b = tj.pts[si + 1]!;
      const ua = (a[0] - pt[0]) * tx + (a[1] - pt[1]) * ty;
      const ub = (b[0] - pt[0]) * tx + (b[1] - pt[1]) * ty;
      if ((ua < -0.9 && ub < -0.9) || (ua > 0.9 && ub > 0.9)) continue;
      const frac = Math.abs(ub - ua) > 1e-6 ? Math.max(0, Math.min(1, -ua / (ub - ua))) : 0.5;
      const qx = a[0] + (b[0] - a[0]) * frac;
      const qy = a[1] + (b[1] - a[1]) * frac;
      if (Math.abs((qx - pt[0]) * tx + (qy - pt[1]) * ty) > 0.9) continue;
      const lat = (qx - pt[0]) * nx + (qy - pt[1]) * ny;
      if (Math.abs(lat) < TIMBER_EXTEND_MAX_M) {
        span[0] = Math.min(span[0], lat - SLEEPER_HALF_LEN_M);
        span[1] = Math.max(span[1], lat + SLEEPER_HALF_LEN_M);
        extended = true;
      }
    }
  }
  return extended;
}

/**
 * Unified perpendicular switch timbers (bearers) locked to 1.62 m pitch across overlapping tracks:
 * along each track (in rank order, clear of its own overlapping stretches `overlapIntervalsByIdx`),
 * every sleeper that reaches under a lower-ranked track beside it, drawn at its full length.
 */
export function compileSwitchTimbers(
  indexed: readonly IndexedTrack[], overlapIntervalsByIdx: ReadonlyArray<ReadonlyArray<[number, number]>>,
): Array<readonly [Pt2, Pt2]> {
  const switchTimbers: Array<readonly [Pt2, Pt2]> = [];
  const span: [number, number] = [0, 0];
  for (let i = 0; i < indexed.length; i++) {
    const ti = indexed[i]!;
    const lowerNear: IndexedTrack[] = [];
    for (let j = i + 1; j < indexed.length; j++) {
      if (boxesNear(ti.bbox, indexed[j]!.bbox, TIMBER_EXTEND_MAX_M + 1.0)) lowerNear.push(indexed[j]!);
    }
    if (lowerNear.length === 0) continue;
    const ownOverlaps = overlapIntervalsByIdx[i]!;
    for (let s = SLEEPER_PITCH_M * 0.5; s < ti.arcLen; s += SLEEPER_PITCH_M) {
      if (ownOverlaps.some(([a, b]) => s >= a && s <= b)) continue;
      const { pt, tx, ty } = sampleTrackAt(ti, s);
      const nx = -ty;
      const ny = tx;
      span[0] = -SLEEPER_HALF_LEN_M;
      span[1] = SLEEPER_HALF_LEN_M;
      const extended = extendSleeperUnderTracks(span, lowerNear, pt, tx, ty);
      const minLat = span[0];
      const maxLat = span[1];
      if (extended && maxLat - minLat > SLEEPER_HALF_LEN_M * 2 + 0.08) {
        switchTimbers.push([
          [pt[0] + nx * minLat, pt[1] + ny * minLat],
          [pt[0] + nx * maxLat, pt[1] + ny * maxLat],
        ]);
      }
    }
  }
  return switchTimbers;
}
