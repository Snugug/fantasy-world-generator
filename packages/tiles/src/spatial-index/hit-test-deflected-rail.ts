import { type IndexedEntity, pointToSegmentDistSq } from './get-building-bboxes.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  CITY_METER_SCALE,
  lonLatToLocalMeters,
  type Route,
  type Settlement,
  type RealizedSettlementGeometry,
} from '@fantasy-maps/core';

interface RailDeflectionContext {
  nodeX: number;
  nodeY: number;
  hx: number;
  hy: number;
  sx: number;
  sy: number;
  bellR: number;
  la: number;
  lb: number;
  hasThroat: boolean;
  lead: number;
  bend: number;
  reach: number;
  ux: number;
  uy: number;
  influenceR: number;
}

function buildRailDeflectionContext(
  cand: Settlement,
  firstRt: Route,
  hubs: NonNullable<RealizedSettlementGeometry['transitHubs']>,
  hubMeters: [number, number],
  radiusM: number,
): RailDeflectionContext | null {
  const fc = firstRt.coordinates;
  if (fc.length < 4) return null;
  const nodeLon = firstRt.fromSettlementId === cand.id ? fc[0]! : fc[fc.length - 2]!;
  const nodeLat = firstRt.fromSettlementId === cand.id ? fc[1]! : fc[fc.length - 1]!;
  const [nodeX, nodeY] = lonLatToLocalMeters(cand.lon, cand.lat, nodeLon, nodeLat, radiusM);
  const hx = hubMeters[0];
  const hy = hubMeters[1];
  const sx = hx - nodeX;
  const sy = hy - nodeY;
  const bellR = Math.max(hubs.railDeflectRadiusM, 2.5 * Math.hypot(sx, sy));
  const la = Math.max(0, hubs.railThroatEndsM?.a ?? 0);
  const lb = Math.max(0, hubs.railThroatEndsM?.b ?? 0);
  const hasThroat = la > 0 || lb > 0;
  const lead = 60;
  const bend = Math.max(320, 1.5 * Math.max(la, lb));
  const reach = Math.max(la, lb) + lead + bend;
  const axis = hubs.railAxisRad ?? 0;
  const ux = Math.cos(axis);
  const uy = Math.sin(axis);
  const influenceR = Math.max(bellR, reach) + 120;
  return { nodeX, nodeY, hx, hy, sx, sy, bellR, la, lb, hasThroat, lead, bend, reach, ux, uy, influenceR };
}

function mapDeflectedRailPoint(ctx: RailDeflectionContext, px: number, py: number): [number, number] {
  let x = px;
  let y = py;
  const rBell = Math.hypot(x - ctx.nodeX, y - ctx.nodeY);
  if (rBell < ctx.bellR) {
    const w = 0.5 * (1 + Math.cos((Math.PI * rBell) / ctx.bellR));
    x += w * ctx.sx;
    y += w * ctx.sy;
  }
  if (ctx.hasThroat) {
    const rdx = x - ctx.hx;
    const rdy = y - ctx.hy;
    const r = Math.hypot(rdx, rdy);
    if (r > 0 && r < ctx.reach) {
      const side =
        ctx.la > 0 && ctx.lb > 0
          ? (rdx * ctx.ux + rdy * ctx.uy >= 0 ? 1 : -1)
          : ctx.la > 0
            ? 1
            : -1;
      const ex = ctx.ux * side;
      const ey = ctx.uy * side;
      const inner = (side > 0 ? ctx.la : ctx.lb) + ctx.lead;
      if (r <= inner) {
        x = ctx.hx + ex * r;
        y = ctx.hy + ey * r;
      } else if (r < inner + ctx.bend) {
        const g = 0.5 * (1 + Math.cos((Math.PI * (r - inner)) / ctx.bend));
        const phi = Math.atan2(ex * rdy - ey * rdx, ex * rdx + ey * rdy) * (1 - g);
        const c = Math.cos(phi);
        const s = Math.sin(phi);
        x = ctx.hx + r * (c * ex - s * ey);
        y = ctx.hy + r * (c * ey + s * ex);
      }
    }
  }
  return [x, y];
}

function minStationRailSpurDistSq(geom: RealizedSettlementGeometry, dxM: number, dyM: number): number {
  let best = Infinity;
  for (const st of geom.streets) {
    if (st.tier !== 'rail-spur') continue;
    const coords = st.coords;
    const nPts = coords.length >>> 1;
    for (let k = 0; k + 1 < nPts; k++) {
      const ax = coords[k * 2]! / CITY_METER_SCALE;
      const ay = coords[k * 2 + 1]! / CITY_METER_SCALE;
      const bx = coords[(k + 1) * 2]! / CITY_METER_SCALE;
      const by = coords[(k + 1) * 2 + 1]! / CITY_METER_SCALE;
      const d2 = pointToSegmentDistSq(dxM, dyM, ax, ay, bx, by);
      if (d2 < best) best = d2;
    }
  }
  return best;
}

function hitTestDeflectedRoute(
  cand: Settlement,
  rt: Route,
  ctx: RailDeflectionContext,
  dxM: number,
  dyM: number,
  radiusM: number,
  bestDeflectedRail: { now: Route | null },
  bestDeflectedRailDistSqM: { now: number },
): void {
  const c = rt.coordinates;
  const ptCount = c.length >>> 1;
  for (let k = 0; k + 1 < ptCount; k++) {
    const [ax0, ay0] = lonLatToLocalMeters(cand.lon, cand.lat, c[k * 2]!, c[k * 2 + 1]!, radiusM);
    const [bx0, by0] = lonLatToLocalMeters(cand.lon, cand.lat, c[(k + 1) * 2]!, c[(k + 1) * 2 + 1]!, radiusM);
    if (
      Math.max(ax0, bx0) < -ctx.influenceR - 250 ||
      Math.min(ax0, bx0) > ctx.influenceR + 250 ||
      Math.max(ay0, by0) < -ctx.influenceR - 250 ||
      Math.min(ay0, by0) > ctx.influenceR + 250
    ) {
      continue;
    }
    const segLen = Math.hypot(bx0 - ax0, by0 - ay0);
    const steps = Math.max(1, Math.min(48, Math.ceil(segLen / 40)));
    let prev = mapDeflectedRailPoint(ctx, ax0, ay0);
    for (let sIdx = 1; sIdx <= steps; sIdx++) {
      const t = sIdx / steps;
      const cur = mapDeflectedRailPoint(ctx, ax0 + (bx0 - ax0) * t, ay0 + (by0 - ay0) * t);
      const d2 = pointToSegmentDistSq(dxM, dyM, prev[0], prev[1], cur[0], cur[1]);
      if (d2 <= bestDeflectedRailDistSqM.now) {
        // Ignore segments strictly inside the station throat (those are handled by real rail-spur tracks above)
        const mx = (prev[0] + cur[0]) * 0.5 - ctx.hx;
        const my = (prev[1] + cur[1]) * 0.5 - ctx.hy;
        const side =
          ctx.la > 0 && ctx.lb > 0
            ? (mx * ctx.ux + my * ctx.uy >= 0 ? 1 : -1)
            : ctx.la > 0
              ? 1
              : -1;
        const tLen = side > 0 ? ctx.la : ctx.lb;
        if (!ctx.hasThroat || mx * mx + my * my >= tLen * tLen) {
          bestDeflectedRailDistSqM.now = d2;
          bestDeflectedRail.now = rt;
        }
      }
      prev = cur;
    }
  }
}

export function hitTestDeflectedCityRail(
  self: SpatialQueryEngine,
  sHits: ReadonlyArray<IndexedEntity<Settlement>>,
  lon: number,
  lat: number,
  radiusM: number,
  suppressedLandCityCenters: Array<{ lon: number; lat: number; handOffR: number }>,
  suppressedRailRouteIds: Set<number>,
  bestDeflectedRail: { now: Route | null },
  bestDeflectedRailDistSqM: { now: number },
): void {
  for (const sItem of sHits) {
    const cand = sItem.entity;
    const geom = cand.realizedGeometry ?? self.resolveSettlementGeometry?.(self.state, cand) ?? null;
    const hubs = geom?.transitHubs;
    if (!geom || !hubs) continue;
    const [dxM, dyM] = lonLatToLocalMeters(cand.lon, cand.lat, lon, lat, radiusM);
    if (hubs.roadHandOffRadiusM > 20) {
      suppressedLandCityCenters.push({ lon: cand.lon, lat: cand.lat, handOffR: hubs.roadHandOffRadiusM });
    }
    const hubMeters = hubs.railHubMeters;
    if (!hubMeters || hubs.railDeflectRadiusM <= 0) continue;

    const cityRailRoutes = self.state.routes.filter(
      (r) => r.medium === 'rail' && (r.fromSettlementId === cand.id || r.toSettlementId === cand.id),
    );
    if (cityRailRoutes.length === 0) continue;

    const firstRt = cityRailRoutes[0]!;
    const ctx = buildRailDeflectionContext(cand, firstRt, hubs, hubMeters, radiusM);
    if (!ctx) continue;

    const distToNode = Math.hypot(dxM - ctx.nodeX, dyM - ctx.nodeY);
    const distToHub = Math.hypot(dxM - ctx.hx, dyM - ctx.hy);
    if (distToNode > ctx.influenceR && distToHub > ctx.influenceR) continue;

    // Hit-test station rail-spur tracks directly
    const hitStationTrackDistSq = minStationRailSpurDistSq(geom, dxM, dyM);
    if (hitStationTrackDistSq <= bestDeflectedRailDistSqM.now) {
      bestDeflectedRailDistSqM.now = hitStationTrackDistSq;
      bestDeflectedRail.now = firstRt;
    }

    for (const rt of cityRailRoutes) {
      suppressedRailRouteIds.add(rt.id);
      hitTestDeflectedRoute(cand, rt, ctx, dxM, dyM, radiusM, bestDeflectedRail, bestDeflectedRailDistSqM);
    }
  }
}
