import {
  goodsTrainLengthFor,
  type RailStretchCapacity,
  VICTORIAN_RAIL_PARAMS,
  type WorldState,
} from '@fantasy-maps/core';
import { clamp, flatCoordsToLine, PASSING_LOOP_SCALAR_B, type Point2D } from './group-rings-into-polygons.js';

const TURNOUT_SAMPLES_PER_END = 8;

/**
 * Emits open-line passing loops (single track) and paired intermediate refuges (double track)
 * from `railStretchCapacities` with smooth C1 cosine S-curve turnouts (`divM = 36 m`, 9 vertices
 * per turnout) so tracks diverge tangentially with zero polygonal knees.
 */
export function appendRailPassingLoops(
  state: WorldState,
  capacities: ReadonlyMap<number, RailStretchCapacity>,
  stationDeferById: ReadonlyMap<number, number>,
  railFeatures: GeoJSON.Feature[],
): void {
  const radiusM = state.meta.planetRadiusMeters;
  const mPerDegLat = (radiusM * Math.PI) / 180;
  const trackSpacingM = VICTORIAN_RAIL_PARAMS.trackSpacingM;
  const openTrackCentreM = trackSpacingM * 0.5;
  const divM = 36;
  const goodsLenM = goodsTrainLengthFor(VICTORIAN_RAIL_PARAMS);
  const minStationClearM = 1_200;
  let loopSeq = 0;

  for (const r of state.routes) {
    if (r.medium !== 'rail') continue;
    const cap = capacities.get(r.id);
    if (!cap || cap.holdingAlongM.length === 0) continue;
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;

    const cumM = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const midLatRad = ((a[1] + b[1]) * 0.5 * Math.PI) / 180;
      const mPerDegLon = Math.max(1e-3, mPerDegLat * Math.cos(midLatRad));
      cumM[i] = cumM[i - 1]! + Math.hypot((b[0] - a[0]) * mPerDegLon, (b[1] - a[1]) * mPerDegLat);
    }
    const totalM = cumM[pts.length - 1]!;
    const standM = cap.singleTrack ? Math.min(200, goodsLenM) : goodsLenM;
    const halfSpanM = standM * 0.5 + divM;
    const clearFromM = Math.max(minStationClearM, stationDeferById.get(r.fromSettlementId) ?? 0);
    const clearToM = Math.max(minStationClearM, stationDeferById.get(r.toSettlementId) ?? 0);
    if (totalM < clearFromM + clearToM + 2 * halfSpanM) continue;

    const blockedSeg = new Uint8Array(pts.length);
    for (const spans of [r.tunnelSpans, r.bridgeSpans, r.sharedSpans]) {
      for (const [a, b] of spans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }
    }
    const spanHasBlockedSeg = (sStart: number, sEnd: number): boolean => {
      for (let i = 0; i < pts.length - 1; i++) {
        if (blockedSeg[i] === 1 && cumM[i + 1]! > sStart && cumM[i]! < sEnd) return true;
      }
      return false;
    };

    const sampleAt = (sM: number) => {
      const s = clamp(sM, 0, totalM);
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
      const nx = -dyM / lenM;
      const ny = dxM / lenM;
      return { lon, lat, nx, ny, mPerDegLon, blocked: blockedSeg[lo] === 1 };
    };

    const scalarA = r.traffic.trade + r.traffic.administrative;
    const offsets: ReadonlyArray<readonly [number, number]> = cap.singleTrack
      ? [[0, trackSpacingM]]
      : [
          [openTrackCentreM, trackSpacingM],
          [-openTrackCentreM, -trackSpacingM],
        ];

    for (const centerM of cap.holdingAlongM) {
      if (centerM - halfSpanM < clearFromM || centerM + halfSpanM > totalM - clearToM) continue;
      const s0 = centerM - halfSpanM;
      const s1 = centerM + halfSpanM;
      if (spanHasBlockedSeg(s0, s1)) continue;
      const totalSpan = s1 - s0;
      const uVals: number[] = [];
      for (let k = 0; k <= TURNOUT_SAMPLES_PER_END; k++) {
        uVals.push((divM * k) / TURNOUT_SAMPLES_PER_END);
      }
      const midSteps = Math.max(3, Math.ceil((totalSpan - 2 * divM) / 45));
      for (let k = 1; k < midSteps; k++) {
        uVals.push(divM + ((totalSpan - 2 * divM) * k) / midSteps);
      }
      for (let k = 0; k <= TURNOUT_SAMPLES_PER_END; k++) {
        uVals.push(totalSpan - divM + (divM * k) / TURNOUT_SAMPLES_PER_END);
      }
      const allU = Array.from(new Set(uVals)).sort((a, b) => a - b);
      const evaluated = allU.map((u) => ({ u, p: sampleAt(s0 + u) }));
      if (evaluated.length < 4 || evaluated.some((x) => x.p.blocked)) continue;

      for (const [baseOff, latOff] of offsets) {
        const coords: Point2D[] = [];
        for (const { u, p } of evaluated) {
          let blend = 1;
          if (u < divM) {
            blend = 0.5 * (1 - Math.cos((Math.PI * u) / divM));
          } else if (u > totalSpan - divM) {
            blend = 0.5 * (1 - Math.cos((Math.PI * (totalSpan - u)) / divM));
          }
          const offM = baseOff + latOff * blend;
          coords.push([p.lon + (p.nx * offM) / p.mPerDegLon, p.lat + (p.ny * offM) / mPerDegLat]);
        }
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
}
