import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import { clamp, flatCoordsToLine, PASSING_LOOP_SCALAR_B, type Point2D } from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesLandSeaRiverRoutes } from './land-sea-river-routes.js';
import { goodsTrainLengthFor, railStretchCapacities, VICTORIAN_RAIL_PARAMS } from '@fantasy-maps/core';

/** Part of `buildWorldGeoJsonSources`: `seenRailSegments`, `railFeatures`, `railServiceFeatures`, `BRANCH_LEFT_SLOT_SIGN`. */
export function worldGeoJsonSourcesRailServiceFeatures(
  args: BuildWorldGeoJsonSourcesArgs, landSeaRiverRoutesPart: WorldGeoJsonSourcesLandSeaRiverRoutes,
) {
  const { state } = args;
  const { landSeaRiverRoutes, meta, quantPt, routeFeatures, seenLandSegments, seenSeaSegments } = landSeaRiverRoutesPart;
  for (const { r, surfaceCat } of landSeaRiverRoutes) {
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    const isMaritime = r.medium === 'sea' || r.medium === 'river';
    const seenSet = isMaritime ? seenSeaSegments : seenLandSegments;
    // scalarB: 0 = standard land road, 1 = ocean sea lane, 2 = river route, 3 = bridge deck, 4 = ferry crossing
    const baseScalarB = r.medium === 'river' ? 2 : r.medium === 'sea' ? 1 : 0;
    const segSpanKind = !isMaritime && (r.bridgeSpans?.length || r.ferrySpans?.length)
      ? new Uint8Array(pts.length)
      : null;
    if (segSpanKind) {
      for (const [a, b] of r.ferrySpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) segSpanKind[i] = 4;
      }
      for (const [a, b] of r.bridgeSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) segSpanKind[i] = 3;
      }
    }

    let run: Array<Point2D> = [];
    let runScalarB = baseScalarB;
    const flushLandRun = () => {
      if (run.length >= 2) {
        routeFeatures.push({
          type: 'Feature',
          id: r.id,
          properties: { category: surfaceCat, scalarA, scalarB: runScalarB },
          geometry: { type: 'LineString', coordinates: run },
        });
      }
      run = [];
    };

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const ka = quantPt(a);
      const kb = quantPt(b);
      if (ka === kb) continue;
      const segKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenSet.has(segKey)) {
        flushLandRun();
      } else {
        seenSet.add(segKey);
        const segB = segSpanKind ? (segSpanKind[i] || baseScalarB) : baseScalarB;
        if (run.length > 0 && segB !== runScalarB) flushLandRun();
        if (run.length === 0) {
          run.push(a, b);
          runScalarB = segB;
        } else {
          run.push(b);
        }
      }
    }
    flushLandRun();
  }
  const seenRailSegments = new Set<string>();
  const railFeatures: GeoJSON.Feature[] = [];
  // Defer macro rail bridge feature-splitting within 1,100 m of rail station centers so city-tile
  // throat cutting & post-warp `tagWarpedRailBridges` (which covers >= 1,100 m) never inherit stale
  // unwarped bridge stubs near large metropolis stations.
  const RAIL_STATION_BRIDGE_DEFER_M = 1_100;
  const railStationIds = new Set<number>();
  for (const r of state.routes) {
    if (r.medium === 'rail') {
      railStationIds.add(r.fromSettlementId);
      railStationIds.add(r.toSettlementId);
    }
  }
  const railMPerDegLat = (meta.planetRadiusMeters * Math.PI) / 180;
  const railStationsPos: Array<{ lon: number; lat: number; mPerDegLon: number; deferR2: number }> = [];
  const stationDeferById = new Map<number, number>();
  for (const s of state.settlements) {
    if (!railStationIds.has(s.id)) continue;
    const estTownR = Math.max(160, Math.sqrt(((Math.max(500, s.population) / 3_200) * 1_000_000) / Math.PI));
    const deferM = Math.max(3_600, Math.min(4_800, estTownR * 1.8));
    stationDeferById.set(s.id, deferM);
    railStationsPos.push({
      lon: s.lon,
      lat: s.lat,
      mPerDegLon: Math.max(1e-3, railMPerDegLat * Math.cos((s.lat * Math.PI) / 180)),
      deferR2: deferM * deferM,
    });
  }
  const nearRailStation = (p: Point2D): boolean => {
    for (let i = 0; i < railStationsPos.length; i++) {
      const s = railStationsPos[i]!;
      const dx = (p[0] - s.lon) * s.mPerDegLon;
      const dy = (p[1] - s.lat) * railMPerDegLat;
      if (dx * dx + dy * dy <= s.deferR2) return true;
    }
    return false;
  };
  for (const r of state.routes) {
    if (r.medium !== 'rail') continue;
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    // Segment i (point i to point i + 1) is underground when a tunnel span covers it (1),
    // or on a river bridge when a bridge span covers it (2). Tunnel takes priority if both overlap.
    const segMode = new Uint8Array(pts.length);
    const portal = new Uint8Array(pts.length);
    for (const [a, b] of r.bridgeSpans ?? []) {
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(pts.length - 1, Math.max(a, b));
      if (hi <= lo) continue;
      for (let i = lo; i < hi; i++) {
        if (!nearRailStation(pts[i]!) && !nearRailStation(pts[i + 1]!)) segMode[i] = 2;
      }
    }
    for (const [a, b] of r.tunnelSpans ?? []) {
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(pts.length - 1, Math.max(a, b));
      if (hi <= lo) continue;
      for (let i = lo; i < hi; i++) segMode[i] = 1;
      portal[lo] = 1;
      portal[hi] = 1;
    }
    let run: Array<Point2D> = [];
    let runMode = 0;
    let runStartIdx = 0;
    let runEndIdx = 0;
    const flush = () => {
      if (run.length >= 2) {
        railFeatures.push({
          type: 'Feature',
          id: r.id,
          properties:
            runMode === 1
              ? {
                  category: 5,
                  scalarA,
                  scalarB: 1,
                  tunnel: 1,
                  portalStart: portal[runStartIdx]!,
                  portalEnd: portal[runEndIdx]!,
                }
              : runMode === 2
                ? { category: 5, scalarA, scalarB: 5, bridge: 1 }
                : { category: 5, scalarA, scalarB: 0 },
          geometry: { type: 'LineString', coordinates: run },
        });
      }
      run = [];
    };

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const ka = quantPt(a);
      const kb = quantPt(b);
      if (ka === kb) continue;
      const segKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenRailSegments.has(segKey)) {
        flush();
      } else {
        seenRailSegments.add(segKey);
        const curMode = segMode[i]!;
        if (run.length > 0 && curMode !== runMode) flush();
        if (run.length === 0) {
          run.push(a, b);
          runMode = curMode;
          runStartIdx = i;
        } else {
          run.push(b);
        }
        runEndIdx = i + 1;
      }
    }
    flush();
  }
  // Open-line passing loops (single track) and intermediate refuges (double track) from railStretchCapacities.
  // Drawn as single 2.7 m tracks (scalarB = PASSING_LOOP_SCALAR_B) visible from track-detail zoom.
  {
    const capacities = railStretchCapacities(state);
    const radiusM = meta.planetRadiusMeters;
    const mPerDegLat = (radiusM * Math.PI) / 180;
    const trackSpacingM = VICTORIAN_RAIL_PARAMS.trackSpacingM;
    const openTrackCentreM = trackSpacingM * 0.5;
    const divM = 30;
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
      for (const [a, b] of r.tunnelSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }
      for (const [a, b] of r.bridgeSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }
      for (const [a, b] of r.sharedSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }
      const spanHasBlockedSeg = (sStart: number, sEnd: number): boolean => {
        for (let i = 0; i < pts.length - 1; i++) {
          if (blockedSeg[i] === 1 && cumM[i + 1]! > sStart && cumM[i]! < sEnd) return true;
        }
        return false;
      };

      const sampleAt = (sM: number): { lon: number; lat: number; nx: number; ny: number; mPerDegLon: number; blocked: boolean } => {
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
        // Left unit normal in local east/north metres.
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
        const steps = Math.max(8, Math.ceil((2 * halfSpanM) / 45));
        const samples: Array<{ u: number; p: ReturnType<typeof sampleAt> }> = [];
        let blocked = false;
        for (let k = 0; k <= steps; k++) {
          const frac = k / steps;
          const u = frac * 2 * halfSpanM;
          const p = sampleAt(s0 + u);
          if (p.blocked) {
            blocked = true;
            break;
          }
          samples.push({ u, p });
        }
        if (blocked || samples.length < 4) continue;
        // Include exact end samples at s0, s0 + divM, s1 - divM, s1 for crisp turnout knees.
        const keyOffsets = [0, divM * 0.5, divM, 2 * halfSpanM - divM, 2 * halfSpanM - divM * 0.5, 2 * halfSpanM];
        const allU = Array.from(new Set([...samples.map((x) => x.u), ...keyOffsets])).sort((a, b) => a - b);
        const evaluated = allU.map((u) => ({ u, p: sampleAt(s0 + u) }));
        if (evaluated.some((x) => x.p.blocked)) continue;
        const totalSpan = s1 - s0;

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
  // Train services: one piece per service per stretch it runs over, with the service's index (its
  // colour) and its slot among the services sharing that stretch (drawn side by side).
  const railServiceFeatures: GeoJSON.Feature[] = [];
  /** Which way a positive slot moves a service line: +1 to the left of its drawn direction, -1 to the right. */
  const BRANCH_LEFT_SLOT_SIGN = 1;
  return { BRANCH_LEFT_SLOT_SIGN, railFeatures, railServiceFeatures };
}

export type WorldGeoJsonSourcesRailServiceFeatures = ReturnType<typeof worldGeoJsonSourcesRailServiceFeatures>;
