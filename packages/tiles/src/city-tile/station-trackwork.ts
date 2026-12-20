import { CITY_METER_SCALE, type RealizedSettlementGeometry } from '@fantasy-maps/core';
import type { Pt2 } from './clip-polygon-to-rect.js';
import { compileSwitchTimbers } from './station-switch-timbers.js';
import { OVERLAP_DIST_M, splitTrackByOverlap, type TrackPieceWithDist } from './station-track-overlaps.js';
import {
  boxesNear,
  computeBBox,
  cumArc,
  extendThroatEnds,
  type IndexedTrack,
  type RawStationTrack,
  smoothQuantizedCurve,
  type StationThroatSpec,
} from './station-trackwork-geom.js';

export type { RawStationTrack, StationThroatSpec, TrackPieceWithDist };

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

const trackworkCache = new WeakMap<RealizedSettlementGeometry, CompiledStationTrackwork>();

/** The tracks worth drawing (smoothed, run on to the throat ends, 0.25 m or longer), ranked: straight before curved, long before short. */
function indexStationTracks(rawTracks: ReadonlyArray<RawStationTrack>, throat?: StationThroatSpec): IndexedTrack[] {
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
  return indexed;
}

/**
 * Compiles station tracks into non-conflicting clear/overlap runs, unified 1.62 m switch timbers
 * (bearers), and frog check rails so turnouts and crossovers render as realistic railway trackwork.
 */
export function compileStationTrackwork(
  rawTracks: ReadonlyArray<RawStationTrack>,
  throat?: StationThroatSpec,
): CompiledStationTrackwork {
  const indexed = indexStationTracks(rawTracks, throat);
  const tracks: CompiledTrackEntry[] = [];
  const overlapIntervalsByIdx: Array<Array<[number, number]>> = indexed.map(() => []);
  const checkRails: Array<readonly [Pt2, Pt2]> = [];

  for (let j = 0; j < indexed.length; j++) {
    const tj = indexed[j]!;
    const higherNear: IndexedTrack[] = [];
    for (let i = 0; i < j; i++) {
      if (boxesNear(indexed[i]!.bbox, tj.bbox, OVERLAP_DIST_M + 0.5)) higherNear.push(indexed[i]!);
    }
    const { clearRuns, overlapRuns } =
      higherNear.length === 0
        ? { clearRuns: [{ pts: tj.pts, startDistM: 0 }], overlapRuns: [] }
        : splitTrackByOverlap(tj, higherNear, overlapIntervalsByIdx[j]!, checkRails);
    tracks.push({
      id: tj.id,
      freight: tj.freight,
      widthMeters: tj.widthMeters,
      minZoom: tj.minZoom,
      clearRuns,
      overlapRuns,
    });
  }
  return { tracks, switchTimbers: compileSwitchTimbers(indexed, overlapIntervalsByIdx), checkRails };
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
