import { railStretchCapacities, type Route, stationApproachM, type WorldState } from '@fantasy-maps/core';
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

type SeenSegments = Map<number, number | number[]>;

/** Per-segment span kind of a land route (3 = bridge deck, 4 = ferry crossing, 0 = none), or null when it has neither. */
function landSpanKinds(r: Route, nPts: number): Uint8Array | null {
  if (!r.bridgeSpans?.length && !r.ferrySpans?.length) return null;
  const kinds = new Uint8Array(nPts);
  for (const [spans, kind] of [[r.ferrySpans, 4], [r.bridgeSpans, 3]] as const) {
    for (const [a, b] of spans ?? []) {
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(nPts - 1, Math.max(a, b));
      for (let i = lo; i < hi; i++) kinds[i] = kind;
    }
  }
  return kinds;
}

/** The land, sea and river route features, each physical segment drawn once (surface-priority order). */
function appendSurfaceRouteFeatures(part: WorldGeoJsonSourcesLandSeaRiverRoutes): void {
  const { landSeaRiverRoutes, quantPt, routeFeatures, seenLandSegments, seenSeaSegments } = part;
  for (const { r, surfaceCat } of landSeaRiverRoutes) {
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    const isMaritime = r.medium === 'sea' || r.medium === 'river';
    const seenSet = isMaritime ? seenSeaSegments : seenLandSegments;
    // scalarB: 0 = standard land road, 1 = ocean sea lane, 2 = river route, 3 = bridge deck, 4 = ferry crossing
    const baseScalarB = r.medium === 'river' ? 2 : r.medium === 'sea' ? 1 : 0;
    const segSpanKind = isMaritime ? null : landSpanKinds(r, pts.length);
    let run: Point2D[] = [];
    let runScalarB = baseScalarB;
    const flush = () => {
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
      const ka = quantPt(pts[i]!);
      const kb = quantPt(pts[i + 1]!);
      if (ka === kb) continue;
      if (markSegmentSeen(seenSet, ka, kb)) {
        flush();
        continue;
      }
      const segB = segSpanKind ? (segSpanKind[i] || baseScalarB) : baseScalarB;
      if (run.length > 0 && segB !== runScalarB) flush();
      if (run.length === 0) {
        run.push(pts[i]!, pts[i + 1]!);
        runScalarB = segB;
      } else {
        run.push(pts[i + 1]!);
      }
    }
    flush();
  }
}

/**
 * Whether a point lies inside a rail station town's own approach (`stationApproachM`), where the
 * town's map draws the line and its bridges (city-tile throat cutting and `tagWarpedRailBridges`).
 */
function nearRailStationTest(state: WorldState): (p: Point2D) => boolean {
  const railStationIds = new Set<number>();
  for (const r of state.routes) {
    if (r.medium !== 'rail') continue;
    railStationIds.add(r.fromSettlementId);
    railStationIds.add(r.toSettlementId);
  }
  const mPerDegLat = (state.meta.planetRadiusMeters * Math.PI) / 180;
  const zones: Array<{ lon: number; lat: number; mPerDegLon: number; r2: number }> = [];
  for (const s of state.settlements) {
    if (!railStationIds.has(s.id)) continue;
    const r = stationApproachM(s.population);
    zones.push({ lon: s.lon, lat: s.lat, mPerDegLon: Math.max(1e-3, mPerDegLat * Math.cos((s.lat * Math.PI) / 180)), r2: r * r });
  }
  return (p) =>
    zones.some((z) => {
      const dx = (p[0] - z.lon) * z.mPerDegLon;
      const dy = (p[1] - z.lat) * mPerDegLat;
      return dx * dx + dy * dy <= z.r2;
    });
}

/** Per-segment mode of a rail route (1 = tunnel, 2 = open-line bridge, 0 = plain track) and its tunnel portals. */
function railSegmentModes(r: Route, pts: Point2D[], nearRailStation: (p: Point2D) => boolean) {
  const segMode = new Uint8Array(pts.length);
  const portal = new Uint8Array(pts.length);
  for (const [a, b] of r.bridgeSpans ?? []) {
    const lo = Math.max(0, Math.min(a, b));
    const hi = Math.min(pts.length - 1, Math.max(a, b));
    for (let i = lo; i < hi; i++) {
      if (!nearRailStation(pts[i]!) && !nearRailStation(pts[i + 1]!)) segMode[i] = 2;
    }
  }
  // A tunnel takes priority where it overlaps a bridge.
  for (const [a, b] of r.tunnelSpans ?? []) {
    const lo = Math.max(0, Math.min(a, b));
    const hi = Math.min(pts.length - 1, Math.max(a, b));
    if (hi <= lo) continue;
    for (let i = lo; i < hi; i++) segMode[i] = 1;
    portal[lo] = 1;
    portal[hi] = 1;
  }
  return { segMode, portal };
}

/** Properties of a rail run in `mode` (see `railSegmentModes`). */
function railRunProperties(mode: number, scalarA: number, singleTrack: boolean, portalStart: number, portalEnd: number) {
  if (mode === 1) return { category: 5, scalarA, scalarB: 1, tunnel: 1, portalStart, portalEnd };
  const single = singleTrack ? { singleTrack: 1 } : {};
  if (mode === 2) return { category: 5, scalarA, scalarB: singleTrack ? SINGLE_TRACK_BRIDGE_SCALAR_B : 5, bridge: 1, ...single };
  return { category: 5, scalarA, scalarB: singleTrack ? SINGLE_TRACK_RAIL_SCALAR_B : 0, ...single };
}

/**
 * The one position drawn for each rail point: points of different routes in one quantum of
 * `quantPt` are one physical point of track (the segments joining them are drawn once), so each is
 * drawn where the first route of `routes` to reach it has it, by track and by train services alike.
 */
function railPointCanon(routes: readonly Route[], quantPt: (p: Point2D) => number): (p: Point2D) => Point2D {
  const canon = new Map<number, Point2D>();
  for (const r of routes) {
    for (const p of flatCoordsToLine(r.coordinates)) {
      const k = quantPt(p);
      if (!canon.has(k)) canon.set(k, p);
    }
  }
  return (p) => canon.get(quantPt(p)) ?? p;
}

/** `features`' lines with every point moved onto the track's position for it (`railPointCanon`), repeats dropped. */
export function snapToTrack(features: GeoJSON.Feature[], onTrack: (p: Point2D) => Point2D): void {
  for (const f of features) {
    if (f.geometry.type !== 'LineString') continue;
    const out: Point2D[] = [];
    for (const p of f.geometry.coordinates as Point2D[]) {
      const q = onTrack(p);
      const prev = out[out.length - 1];
      if (!prev || prev[0] !== q[0] || prev[1] !== q[1]) out.push(q);
    }
    f.geometry.coordinates = out;
  }
}

type RailCtx = {
  quantPt: (p: Point2D) => number;
  onTrack: (p: Point2D) => Point2D;
  seen: SeenSegments;
  nearRailStation: (p: Point2D) => boolean;
  out: GeoJSON.Feature[];
};

/** One rail route's track features, split into runs of one mode, each physical segment drawn once. */
function appendRailRouteFeatures(r: Route, singleTrack: boolean, ctx: RailCtx): void {
  const pts = flatCoordsToLine(r.coordinates).map(ctx.onTrack);
  if (pts.length < 2) return;
  const scalarA = r.traffic.trade + r.traffic.administrative;
  const { segMode, portal } = railSegmentModes(r, pts, ctx.nearRailStation);
  let run: Point2D[] = [];
  let runMode = 0;
  let runStartIdx = 0;
  let runEndIdx = 0;
  const flush = () => {
    if (run.length >= 2) {
      const properties = railRunProperties(runMode, scalarA, singleTrack, portal[runStartIdx]!, portal[runEndIdx]!);
      ctx.out.push({ type: 'Feature', id: r.id, properties, geometry: { type: 'LineString', coordinates: run } });
    }
    run = [];
  };
  for (let i = 0; i < pts.length - 1; i++) {
    const ka = ctx.quantPt(pts[i]!);
    const kb = ctx.quantPt(pts[i + 1]!);
    if (ka === kb) continue;
    if (markSegmentSeen(ctx.seen, ka, kb)) {
      flush();
      continue;
    }
    if (run.length > 0 && segMode[i]! !== runMode) flush();
    if (run.length === 0) {
      run.push(pts[i]!, pts[i + 1]!);
      runMode = segMode[i]!;
      runStartIdx = i;
    } else {
      run.push(pts[i + 1]!);
    }
    runEndIdx = i + 1;
  }
  flush();
}

/**
 * Part of `buildWorldGeoJsonSources`: `railFeatures`, `railServiceFeatures` (filled by step 3, then
 * moved onto the track with `snapToTrack` and `onTrack`), `BRANCH_LEFT_SLOT_SIGN`.
 */
export function worldGeoJsonSourcesRailServiceFeatures(
  args: BuildWorldGeoJsonSourcesArgs, landSeaRiverRoutesPart: WorldGeoJsonSourcesLandSeaRiverRoutes,
) {
  const { state } = args;
  appendSurfaceRouteFeatures(landSeaRiverRoutesPart);
  const railFeatures: GeoJSON.Feature[] = [];
  const capacities = railStretchCapacities(state);
  const isSingle = (r: Route): boolean => capacities.get(r.id)?.singleTrack ?? false;
  // Process double-track routes before single-track routes so any shared stem stays double-track.
  const railRoutes = state.routes.filter((r) => r.medium === 'rail').sort((a, b) => Number(isSingle(a)) - Number(isSingle(b)));
  const { quantPt } = landSeaRiverRoutesPart;
  const onTrack = railPointCanon(railRoutes, quantPt);
  const ctx: RailCtx = { quantPt, onTrack, seen: new Map(), nearRailStation: nearRailStationTest(state), out: railFeatures };
  for (const r of railRoutes) appendRailRouteFeatures(r, isSingle(r), ctx);
  appendRailPassingLoops(state, capacities, railFeatures);
  // Train services: one piece per service per stretch it runs over, with the service's index (its
  // colour) and its slot among the services sharing that stretch (drawn side by side).
  const railServiceFeatures: GeoJSON.Feature[] = [];
  /** Which way a positive slot moves a service line: +1 to the left of its drawn direction, -1 to the right. */
  const BRANCH_LEFT_SLOT_SIGN = 1;
  return { BRANCH_LEFT_SLOT_SIGN, onTrack, railFeatures, railServiceFeatures };
}

export type WorldGeoJsonSourcesRailServiceFeatures = ReturnType<typeof worldGeoJsonSourcesRailServiceFeatures>;
