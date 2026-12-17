import {
  HOLDING_POINT_TURNOUT_M,
  holdingPointStandM,
  type RailStretchCapacity,
  type Route,
  VICTORIAN_RAIL_PARAMS,
  type WorldState,
} from '@fantasy-maps/core';
import { clamp, flatCoordsToLine, PASSING_LOOP_SCALAR_B, type Point2D } from './group-rings-into-polygons.js';

const TURNOUT_SAMPLES_PER_END = 8;

/** A point on a route's line at some metres along it, with the unit left normal there. */
interface LineSample {
  lon: number;
  lat: number;
  nx: number;
  ny: number;
  mPerDegLon: number;
  blocked: boolean;
}

/** A route's polyline measured in metres, with the segments a tunnel, bridge or shared span covers. */
interface MeasuredLine {
  pts: Point2D[];
  cumM: Float64Array;
  totalM: number;
  blockedSeg: Uint8Array;
  mPerDegLat: number;
}

function measureLine(r: Route, pts: Point2D[], mPerDegLat: number): MeasuredLine {
  const cumM = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const midLatRad = ((a[1] + b[1]) * 0.5 * Math.PI) / 180;
    const mPerDegLon = Math.max(1e-3, mPerDegLat * Math.cos(midLatRad));
    cumM[i] = cumM[i - 1]! + Math.hypot((b[0] - a[0]) * mPerDegLon, (b[1] - a[1]) * mPerDegLat);
  }
  const blockedSeg = new Uint8Array(pts.length);
  for (const spans of [r.tunnelSpans, r.bridgeSpans, r.sharedSpans]) {
    for (const [a, b] of spans ?? []) {
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(pts.length - 1, Math.max(a, b));
      for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
    }
  }
  return { pts, cumM, totalM: cumM[pts.length - 1]!, blockedSeg, mPerDegLat };
}

function spanHasBlockedSeg(line: MeasuredLine, sStart: number, sEnd: number): boolean {
  const { pts, cumM, blockedSeg } = line;
  for (let i = 0; i < pts.length - 1; i++) {
    if (blockedSeg[i] === 1 && cumM[i + 1]! > sStart && cumM[i]! < sEnd) return true;
  }
  return false;
}

function sampleAt(line: MeasuredLine, sM: number): LineSample {
  const { pts, cumM, mPerDegLat } = line;
  const s = clamp(sM, 0, line.totalM);
  let lo = 0;
  let hi = pts.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cumM[mid]! <= s) lo = mid;
    else hi = mid - 1;
  }
  const segLen = Math.max(1e-6, cumM[lo + 1]! - cumM[lo]!);
  const t = clamp((s - cumM[lo]!) / segLen, 0, 1);
  const a = pts[lo]!;
  const b = pts[lo + 1]!;
  const lon = a[0] + (b[0] - a[0]) * t;
  const lat = a[1] + (b[1] - a[1]) * t;
  const mPerDegLon = Math.max(1e-3, mPerDegLat * Math.cos((lat * Math.PI) / 180));
  const dxM = (b[0] - a[0]) * mPerDegLon;
  const dyM = (b[1] - a[1]) * mPerDegLat;
  const lenM = Math.max(1e-6, Math.hypot(dxM, dyM));
  return { lon, lat, nx: -dyM / lenM, ny: dxM / lenM, mPerDegLon, blocked: line.blockedSeg[lo] === 1 };
}

/** Distances along one holding point's span (from its start) where its loop is sampled: dense on the turnouts. */
function spanSamples(totalSpan: number, divM: number): number[] {
  const uVals: number[] = [];
  for (let k = 0; k <= TURNOUT_SAMPLES_PER_END; k++) uVals.push((divM * k) / TURNOUT_SAMPLES_PER_END);
  const midSteps = Math.max(3, Math.ceil((totalSpan - 2 * divM) / 45));
  for (let k = 1; k < midSteps; k++) uVals.push(divM + ((totalSpan - 2 * divM) * k) / midSteps);
  for (let k = 0; k <= TURNOUT_SAMPLES_PER_END; k++) uVals.push(totalSpan - divM + (divM * k) / TURNOUT_SAMPLES_PER_END);
  return Array.from(new Set(uVals)).sort((a, b) => a - b);
}

/** One loop or refuge beside the line: `baseOff` from the centreline, swinging out `latOff` by C1 cosine S-curve turnouts. */
function loopCoords(
  evaluated: ReadonlyArray<{ u: number; p: LineSample }>,
  totalSpan: number,
  divM: number,
  baseOff: number,
  latOff: number,
  mPerDegLat: number,
): Point2D[] {
  return evaluated.map(({ u, p }) => {
    let blend = 1;
    if (u < divM) blend = 0.5 * (1 - Math.cos((Math.PI * u) / divM));
    else if (u > totalSpan - divM) blend = 0.5 * (1 - Math.cos((Math.PI * (totalSpan - u)) / divM));
    const offM = baseOff + latOff * blend;
    return [p.lon + (p.nx * offM) / p.mPerDegLon, p.lat + (p.ny * offM) / mPerDegLat];
  });
}

/** The loop(s) of every holding point of one stretch whose span runs over plain open line. */
function stretchLoops(cap: RailStretchCapacity, line: MeasuredLine): Point2D[][] {
  const trackSpacingM = VICTORIAN_RAIL_PARAMS.trackSpacingM;
  const divM = HOLDING_POINT_TURNOUT_M;
  const halfSpanM = holdingPointStandM(cap.singleTrack, VICTORIAN_RAIL_PARAMS) * 0.5 + divM;
  const offsets: ReadonlyArray<readonly [number, number]> = cap.singleTrack
    ? [[0, trackSpacingM]]
    : [
        [trackSpacingM * 0.5, trackSpacingM],
        [-trackSpacingM * 0.5, -trackSpacingM],
      ];
  const loops: Point2D[][] = [];
  for (const centerM of cap.holdingAlongM) {
    const s0 = centerM - halfSpanM;
    const s1 = centerM + halfSpanM;
    if (spanHasBlockedSeg(line, s0, s1)) continue;
    const totalSpan = s1 - s0;
    const evaluated = spanSamples(totalSpan, divM).map((u) => ({ u, p: sampleAt(line, s0 + u) }));
    if (evaluated.length < 4 || evaluated.some((x) => x.p.blocked)) continue;
    for (const [baseOff, latOff] of offsets) loops.push(loopCoords(evaluated, totalSpan, divM, baseOff, latOff, line.mPerDegLat));
  }
  return loops;
}

/**
 * Emits open-line passing loops (single track) and paired intermediate refuges (double track) at
 * the holding points `railStretchCapacities` stands on each stretch's open line, with smooth C1
 * cosine S-curve turnouts so tracks diverge tangentially with zero polygonal knees. A holding point
 * whose span a tunnel, bridge or shared track covers is not drawn.
 */
export function appendRailPassingLoops(
  state: WorldState,
  capacities: ReadonlyMap<number, RailStretchCapacity>,
  railFeatures: GeoJSON.Feature[],
): void {
  const mPerDegLat = (state.meta.planetRadiusMeters * Math.PI) / 180;
  let loopSeq = 0;
  for (const r of state.routes) {
    if (r.medium !== 'rail') continue;
    const cap = capacities.get(r.id);
    if (!cap || cap.holdingAlongM.length === 0) continue;
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    for (const coords of stretchLoops(cap, measureLine(r, pts, mPerDegLat))) {
      loopSeq++;
      railFeatures.push({
        type: 'Feature',
        id: -(100_000 + loopSeq),
        properties: {
          category: 5,
          scalarA,
          scalarB: PASSING_LOOP_SCALAR_B,
          passingLoop: 1,
          singleTrack: cap.singleTrack ? 1 : 0,
          routeId: r.id,
        },
        geometry: { type: 'LineString', coordinates: coords },
      });
    }
  }
}
