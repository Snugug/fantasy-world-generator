import { CITY_METER_SCALE, type RealizedSettlementGeometry } from '@fantasy-maps/core';
import type { Pt2 } from './clip-polygon-to-rect.js';
import {
  boxesNear,
  computeBBox,
  cumArc,
  extendThroatEnds,
  type IndexedTrack,
  type RawStationTrack,
  sampleTrackAt,
  signedProjOnTrack,
  smoothQuantizedCurve,
  type StationThroatSpec,
} from './station-trackwork-geom.js';

export type { RawStationTrack, StationThroatSpec };

export interface TrackPieceWithDist {
  pts: Pt2[];
  startDistM: number;
}

export interface CompiledTrackEntry {
  id: number;
  freight: boolean;
  widthMeters: number;
  minZoom: number;
  clearRuns: TrackPieceWithDist[];
  overlapRuns: TrackPieceWithDist[];
}

export interface CompiledStationTrackwork {
  tracks: CompiledTrackEntry[];
  /** Unified perpendicular switch timbers (bearers) locked to 1.62 m pitch across overlapping tracks. */
  switchTimbers: Array<readonly [Pt2, Pt2]>;
  /** Check rails (guard rails) placed inside outer stock rails opposite every rail-crossing frog. */
  checkRails: Array<readonly [Pt2, Pt2]>;
}

const SLEEPER_PITCH_M = 1.62;
const SLEEPER_HALF_LEN_M = 1.161;
const OVERLAP_DIST_M = 2.50;
const TIMBER_EXTEND_MAX_M = 2.60;
const SHADER_RAIL_OFFSET_M = 0.53 * 1.35;
const SHADER_GAUGE_M = 2 * SHADER_RAIL_OFFSET_M;
const CHECK_RAIL_OFFSET_M = SHADER_RAIL_OFFSET_M - 0.14;
const CHECK_RAIL_HALF_LEN_M = 1.55;

const trackworkCache = new WeakMap<RealizedSettlementGeometry, CompiledStationTrackwork>();

/**
 * Compiles station tracks into non-conflicting clear/overlap runs, unified 1.62 m switch timbers
 * (bearers), and frog check rails so turnouts and crossovers render as realistic railway trackwork.
 */
export function compileStationTrackwork(
  rawTracks: ReadonlyArray<RawStationTrack>,
  throat?: StationThroatSpec,
): CompiledStationTrackwork {
  const indexed: IndexedTrack[] = [];
  for (let i = 0; i < rawTracks.length; i++) {
    const rt = rawTracks[i]!;
    if (rt.pts.length < 2) continue;
    const pts = smoothQuantizedCurve(rt.pts);
    extendThroatEnds(pts, throat);
    const cum = cumArc(pts);
    const arcLen = cum[cum.length - 1]!;
    if (arcLen < 0.25) continue;
    const chord = Math.hypot(pts[pts.length - 1]![0] - pts[0]![0], pts[pts.length - 1]![1] - pts[0]![1]);
    indexed.push({
      id: rt.id,
      freight: rt.freight,
      widthMeters: rt.widthMeters,
      minZoom: rt.minZoom,
      pts,
      cum,
      bbox: computeBBox(pts),
      isStraight: chord / arcLen >= 0.9995,
      arcLen,
    });
  }
  indexed.sort((a, b) => Number(b.isStraight) - Number(a.isStraight) || b.arcLen - a.arcLen || a.id - b.id);

  const tracks: CompiledTrackEntry[] = [];
  const overlapIntervalsByIdx: Array<Array<[number, number]>> = indexed.map(() => []);
  const checkRails: Array<readonly [Pt2, Pt2]> = [];

  for (let j = 0; j < indexed.length; j++) {
    const tj = indexed[j]!;
    const higherNear: IndexedTrack[] = [];
    for (let i = 0; i < j; i++) {
      if (boxesNear(indexed[i]!.bbox, tj.bbox, OVERLAP_DIST_M + 0.5)) higherNear.push(indexed[i]!);
    }
    if (higherNear.length === 0) {
      tracks.push({
        id: tj.id,
        freight: tj.freight,
        widthMeters: tj.widthMeters,
        minZoom: tj.minZoom,
        clearRuns: [{ pts: tj.pts, startDistM: 0 }],
        overlapRuns: [],
      });
      continue;
    }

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

    const clearRuns: TrackPieceWithDist[] = [];
    const overlapRuns: TrackPieceWithDist[] = [];
    let curOverlap: boolean | null = null;
    let curPts: Pt2[] = [];
    let curStartS = 0;
    const flush = () => {
      if (curPts.length >= 2 && curOverlap !== null) {
        (curOverlap ? overlapRuns : clearRuns).push({ pts: curPts, startDistM: curStartS });
        if (curOverlap) {
          overlapIntervalsByIdx[j]!.push([curStartS, curStartS + cumArc(curPts)[curPts.length - 1]!]);
        }
      }
      curPts = [];
    };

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
        if ((d0 <= 0 && d1 > 0) || (d0 >= 0 && d1 < 0)) {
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
        prevLat[hi] = projEnd;
      }

      const ov = minDist < OVERLAP_DIST_M;
      if (curOverlap !== null && ov !== curOverlap) flush();
      if (curPts.length === 0) {
        curOverlap = ov;
        curStartS = subS[si]!;
        curPts.push(a, b);
      } else {
        curPts.push(b);
      }
    }
    flush();

    tracks.push({
      id: tj.id,
      freight: tj.freight,
      widthMeters: tj.widthMeters,
      minZoom: tj.minZoom,
      clearRuns,
      overlapRuns,
    });
  }

  const switchTimbers: Array<readonly [Pt2, Pt2]> = [];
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
      let minLat = -SLEEPER_HALF_LEN_M;
      let maxLat = SLEEPER_HALF_LEN_M;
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
            minLat = Math.min(minLat, lat - SLEEPER_HALF_LEN_M);
            maxLat = Math.max(maxLat, lat + SLEEPER_HALF_LEN_M);
            extended = true;
          }
        }
      }
      if (extended && maxLat - minLat > SLEEPER_HALF_LEN_M * 2 + 0.08) {
        switchTimbers.push([
          [pt[0] + nx * minLat, pt[1] + ny * minLat],
          [pt[0] + nx * maxLat, pt[1] + ny * maxLat],
        ]);
      }
    }
  }
  return { tracks, switchTimbers, checkRails };
}

export function getSettlementTrackwork(geom: RealizedSettlementGeometry): CompiledStationTrackwork {
  const cached = trackworkCache.get(geom);
  if (cached) return cached;
  const rawTracks: RawStationTrack[] = [];
  for (let i = 0; i < geom.streets.length; i++) {
    const st = geom.streets[i]!;
    if (st.railCrossing || st.railBridge) continue;
    if (!st.freight && st.tier !== 'rail-spur') continue;
    if (st.coords.length < 4) continue;
    const pts: Pt2[] = [];
    for (let k = 0; k + 1 < st.coords.length; k += 2) {
      pts.push([st.coords[k]! / CITY_METER_SCALE, st.coords[k + 1]! / CITY_METER_SCALE]);
    }
    rawTracks.push({ id: st.id, freight: Boolean(st.freight), widthMeters: st.widthMeters, minZoom: st.minZoom, pts });
  }
  const hubs = geom.transitHubs;
  const throat: StationThroatSpec | undefined =
    hubs?.railHubMeters && hubs.railThroatEndsM && hubs.railAxisRad !== undefined
      ? {
          hub: hubs.railHubMeters,
          axisUx: Math.cos(hubs.railAxisRad),
          axisUy: Math.sin(hubs.railAxisRad),
          throatA: hubs.railThroatEndsM.a,
          throatB: hubs.railThroatEndsM.b,
        }
      : undefined;
  const compiled = compileStationTrackwork(rawTracks, throat);
  trackworkCache.set(geom, compiled);
  return compiled;
}
