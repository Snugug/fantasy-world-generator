import type { Pt2 } from './clip-polygon-to-rect.js';
import { boxesNear, cumArc, type IndexedTrack, signedProjOnTrack } from './station-trackwork-geom.js';

/** A piece of a station track and the distance along the track (metres) at which it starts. */
export interface TrackPieceWithDist {
  pts: Pt2[];
  startDistM: number;
}

/** Tracks whose centrelines come nearer than this share ground (their sleepers would collide). */
export const OVERLAP_DIST_M = 2.50;
const SHADER_RAIL_OFFSET_M = 0.53 * 1.35;
const SHADER_GAUGE_M = 2 * SHADER_RAIL_OFFSET_M;
const CHECK_RAIL_OFFSET_M = SHADER_RAIL_OFFSET_M - 0.14;
const CHECK_RAIL_HALF_LEN_M = 1.55;

/** A track's points with the distance along it of each, cut finer (1.25 m) where `higherNear` tracks are close. */
function subdivideNearTracks(tj: IndexedTrack, higherNear: readonly IndexedTrack[]): { subPts: Pt2[]; subS: number[] } {
  const subPts: Pt2[] = [tj.pts[0]!];
  const subS: number[] = [0];
  for (let si = 0; si + 1 < tj.pts.length; si++) {
    const a = tj.pts[si]!;
    const b = tj.pts[si + 1]!;
    const segLen = tj.cum[si + 1]! - tj.cum[si]!;
    const sb: [number, number, number, number] = [
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
    ];
    const near = higherNear.some((h) => boxesNear(h.bbox, sb, OVERLAP_DIST_M + 0.5));
    const steps = near ? Math.max(1, Math.ceil(segLen / 1.25)) : 1;
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      subPts.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      subS.push(tj.cum[si]! + segLen * u);
    }
  }
  return { subPts, subS };
}

/**
 * The two check rails (guard rails) of a rail-crossing frog: where step `a`→`b` of a track crosses
 * the outer rail of track `h` (its lateral offsets less the gauge, `d0` at `a` and `d1` at `b`,
 * change sign), one inside `h`'s stock rail opposite the frog and one inside the crossing track's.
 */
function pushFrogCheckRails(checkRails: Array<readonly [Pt2, Pt2]>, h: IndexedTrack, a: Pt2, b: Pt2, d0: number, d1: number): void {
  const frac = Math.abs(d0) / Math.max(1e-6, Math.abs(d0 - d1));
  const fx = a[0] + (b[0] - a[0]) * frac;
  const fy = a[1] + (b[1] - a[1]) * frac;
  const fp = signedProjOnTrack(fx, fy, h);
  const side = fp.signedLat >= 0 ? 1 : -1;
  const hNx = -fp.ty;
  const hNy = fp.tx;
  const cHx = fp.pt[0] - side * CHECK_RAIL_OFFSET_M * hNx;
  const cHy = fp.pt[1] - side * CHECK_RAIL_OFFSET_M * hNy;
  checkRails.push([
    [cHx - fp.tx * CHECK_RAIL_HALF_LEN_M, cHy - fp.ty * CHECK_RAIL_HALF_LEN_M],
    [cHx + fp.tx * CHECK_RAIL_HALF_LEN_M, cHy + fp.ty * CHECK_RAIL_HALF_LEN_M],
  ]);
  const jLen = Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1]));
  const jTx = (b[0] - a[0]) / jLen;
  const jTy = (b[1] - a[1]) / jLen;
  const jNx = -jTy;
  const jNy = jTx;
  const toOuter = (fx - fp.pt[0]) * jNx + (fy - fp.pt[1]) * jNy >= 0 ? 1 : -1;
  const cJx = fx + toOuter * CHECK_RAIL_OFFSET_M * jNx;
  const cJy = fy + toOuter * CHECK_RAIL_OFFSET_M * jNy;
  checkRails.push([
    [cJx - jTx * CHECK_RAIL_HALF_LEN_M, cJy - jTy * CHECK_RAIL_HALF_LEN_M],
    [cJx + jTx * CHECK_RAIL_HALF_LEN_M, cJy + jTy * CHECK_RAIL_HALF_LEN_M],
  ]);
}

/** A track being cut into runs that are clear of, or overlap, the tracks ranked above it. */
interface OverlapRunSplit {
  clearRuns: TrackPieceWithDist[];
  overlapRuns: TrackPieceWithDist[];
  /** The stretches (metres along the track) of its overlapping runs. */
  overlapIntervals: Array<[number, number]>;
  /** Whether the run being gathered overlaps; null before the first. */
  curOverlap: boolean | null;
  curPts: Pt2[];
  curStartS: number;
}

/** Ends the run being gathered, keeping it if it has a step. */
function flushRun(split: OverlapRunSplit): void {
  const { curOverlap, curPts, curStartS } = split;
  if (curPts.length >= 2 && curOverlap !== null) {
    (curOverlap ? split.overlapRuns : split.clearRuns).push({ pts: curPts, startDistM: curStartS });
    if (curOverlap) {
      split.overlapIntervals.push([curStartS, curStartS + cumArc(curPts)[curPts.length - 1]!]);
    }
  }
  split.curPts = [];
}

/**
 * Cuts track `tj` into runs clear of the higher-ranked tracks near it (`higherNear`) and runs that
 * overlap one, noting the overlapping stretches in `overlapIntervals` and adding the check rails of
 * every rail crossing it makes to `checkRails`.
 */
export function splitTrackByOverlap(
  tj: IndexedTrack, higherNear: readonly IndexedTrack[], overlapIntervals: Array<[number, number]>,
  checkRails: Array<readonly [Pt2, Pt2]>,
): { clearRuns: TrackPieceWithDist[]; overlapRuns: TrackPieceWithDist[] } {
  const { subPts, subS } = subdivideNearTracks(tj, higherNear);
  const split: OverlapRunSplit = { clearRuns: [], overlapRuns: [], overlapIntervals, curOverlap: null, curPts: [], curStartS: 0 };
  const prevLat = higherNear.map((h) => signedProjOnTrack(subPts[0]![0], subPts[0]![1], h));
  for (let si = 0; si + 1 < subPts.length; si++) {
    const a = subPts[si]!;
    const b = subPts[si + 1]!;
    const mx = 0.5 * (a[0] + b[0]);
    const my = 0.5 * (a[1] + b[1]);
    let minDist = Infinity;
    for (let hi = 0; hi < higherNear.length; hi++) {
      const h = higherNear[hi]!;
      const projEnd = signedProjOnTrack(b[0], b[1], h);
      const projMid = signedProjOnTrack(mx, my, h);
      if (projMid.dist < minDist) minDist = projMid.dist;
      const d0 = Math.abs(prevLat[hi]!.signedLat) - SHADER_GAUGE_M;
      const d1 = Math.abs(projEnd.signedLat) - SHADER_GAUGE_M;
      if ((d0 <= 0 && d1 > 0) || (d0 >= 0 && d1 < 0)) pushFrogCheckRails(checkRails, h, a, b, d0, d1);
      prevLat[hi] = projEnd;
    }

    const ov = minDist < OVERLAP_DIST_M;
    if (split.curOverlap !== null && ov !== split.curOverlap) flushRun(split);
    if (split.curPts.length === 0) {
      split.curOverlap = ov;
      split.curStartS = subS[si]!;
      split.curPts.push(a, b);
    } else {
      split.curPts.push(b);
    }
  }
  flushRun(split);
  return { clearRuns: split.clearRuns, overlapRuns: split.overlapRuns };
}
