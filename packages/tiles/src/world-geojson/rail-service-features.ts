import type { BuildWorldGeoJsonSourcesArgs } from './build-world-geo-json-sources-args.js';
import {
  flatCoordsToLine,
  markSegmentSeen,
  SINGLE_TRACK_BRIDGE_SCALAR_B,
  SINGLE_TRACK_RAIL_SCALAR_B,
  type Point2D,
} from './group-rings-into-polygons.js';
import type { WorldGeoJsonSourcesLandSeaRiverRoutes } from './land-sea-river-routes.js';
import { appendRailPassingLoops } from './rail-passing-loops.js';
import { railStretchCapacities } from '@fantasy-maps/core';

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
      if (markSegmentSeen(seenSet, ka, kb)) {
        flushLandRun();
      } else {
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
  const seenRailSegments = new Map<number, number | number[]>();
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
  const capacities = railStretchCapacities(state);
  // Process double-track routes before single-track routes so any shared stem stays double-track.
  const railRoutes = state.routes
    .filter((r) => r.medium === 'rail')
    .sort((a, b) => Number(capacities.get(a.id)?.singleTrack ?? false) - Number(capacities.get(b.id)?.singleTrack ?? false));
  for (const r of railRoutes) {
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const isSingleTrack = capacities.get(r.id)?.singleTrack ?? false;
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
                ? {
                    category: 5,
                    scalarA,
                    scalarB: isSingleTrack ? SINGLE_TRACK_BRIDGE_SCALAR_B : 5,
                    bridge: 1,
                    ...(isSingleTrack ? { singleTrack: 1 } : {}),
                  }
                : {
                    category: 5,
                    scalarA,
                    scalarB: isSingleTrack ? SINGLE_TRACK_RAIL_SCALAR_B : 0,
                    ...(isSingleTrack ? { singleTrack: 1 } : {}),
                  },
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
      if (markSegmentSeen(seenRailSegments, ka, kb)) {
        flush();
      } else {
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
  appendRailPassingLoops(state, capacities, stationDeferById, railFeatures);
  // Train services: one piece per service per stretch it runs over, with the service's index (its
  // colour) and its slot among the services sharing that stretch (drawn side by side).
  const railServiceFeatures: GeoJSON.Feature[] = [];
  /** Which way a positive slot moves a service line: +1 to the left of its drawn direction, -1 to the right. */
  const BRANCH_LEFT_SLOT_SIGN = 1;
  return { BRANCH_LEFT_SLOT_SIGN, railFeatures, railServiceFeatures };
}

export type WorldGeoJsonSourcesRailServiceFeatures = ReturnType<typeof worldGeoJsonSourcesRailServiceFeatures>;
