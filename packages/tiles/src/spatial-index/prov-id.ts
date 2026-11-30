import { collectHitRailServices } from './build-river-meta-index.js';
import { type HitRailServiceSummary, pointToSegmentDistSq } from './get-building-bboxes.js';
import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import {
  BIOMES,
  CITY_METER_SCALE,
  type Culture,
  lonLatToLocalMeters,
  type RailServiceKind,
  type Religion,
  type Route,
} from '@fantasy-maps/core';

/**
 * Part of `spatialQueryEngineQueryFeaturesAt`: `bestRoute`, `bestRtD`, `routeServiceKinds`, `routeHasExpress`, `resolvedBiome`, `isWater` and what goes with them.
 */
export function spatialQueryEngineQueryFeaturesAtProvId(
  args: SpatialQueryEngineQueryFeaturesAtArgs, inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits,
) {
  const { lat, lon, self, zoom } = args;
  const { cellId, cells, mesh, meta } = inBoundsPart;
  const {
    bestDeflectedRail, bestDeflectedRailDistSqM, bestSettlement, cosLat, lineTolLat, lineTolLon, lineTolSq, qLonScaled, sHits,
    suppressedLandCityCenters, suppressedRailRouteIds, surfaceOverrideBiome,
  } = sHitsPart;
  if (zoom >= 11 && sHits.length > 0) {
    const radiusM = meta.planetRadiusMeters;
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

      // First rail endpoint gives the city's rail node (same convention as city-tile.ts railStationsOf)
      const firstRt = cityRailRoutes[0]!;
      const fc = firstRt.coordinates;
      if (fc.length < 4) continue;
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

      const distToNode = Math.hypot(dxM - nodeX, dyM - nodeY);
      const distToHub = Math.hypot(dxM - hx, dyM - hy);
      const influenceR = Math.max(bellR, reach) + 120;
      if (distToNode > influenceR && distToHub > influenceR) continue;

      const mapRailPoint = (px: number, py: number): [number, number] => {
        let x = px;
        let y = py;
        const rBell = Math.hypot(x - nodeX, y - nodeY);
        if (rBell < bellR) {
          const w = 0.5 * (1 + Math.cos((Math.PI * rBell) / bellR));
          x += w * sx;
          y += w * sy;
        }
        if (hasThroat) {
          const rdx = x - hx;
          const rdy = y - hy;
          const r = Math.hypot(rdx, rdy);
          if (r > 0 && r < reach) {
            const side = la > 0 && lb > 0 ? (rdx * ux + rdy * uy >= 0 ? 1 : -1) : la > 0 ? 1 : -1;
            const ex = ux * side;
            const ey = uy * side;
            const inner = (side > 0 ? la : lb) + lead;
            if (r <= inner) {
              x = hx + ex * r;
              y = hy + ey * r;
            } else if (r < inner + bend) {
              const g = 0.5 * (1 + Math.cos((Math.PI * (r - inner)) / bend));
              const phi = Math.atan2(ex * rdy - ey * rdx, ex * rdx + ey * rdy) * (1 - g);
              const c = Math.cos(phi);
              const s = Math.sin(phi);
              x = hx + r * (c * ex - s * ey);
              y = hy + r * (c * ey + s * ex);
            }
          }
        }
        return [x, y];
      };

      // Hit-test station rail-spur tracks directly
      let hitStationTrackDistSq = Infinity;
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
          if (d2 < hitStationTrackDistSq) hitStationTrackDistSq = d2;
        }
      }
      if (hitStationTrackDistSq <= bestDeflectedRailDistSqM.now) {
        bestDeflectedRailDistSqM.now = hitStationTrackDistSq;
        bestDeflectedRail.now = firstRt;
      }

      for (const rt of cityRailRoutes) {
        suppressedRailRouteIds.add(rt.id);
        const c = rt.coordinates;
        const ptCount = c.length >>> 1;
        for (let k = 0; k + 1 < ptCount; k++) {
          const [ax0, ay0] = lonLatToLocalMeters(cand.lon, cand.lat, c[k * 2]!, c[k * 2 + 1]!, radiusM);
          const [bx0, by0] = lonLatToLocalMeters(cand.lon, cand.lat, c[(k + 1) * 2]!, c[(k + 1) * 2 + 1]!, radiusM);
          if (
            Math.max(ax0, bx0) < -influenceR - 250 ||
            Math.min(ax0, bx0) > influenceR + 250 ||
            Math.max(ay0, by0) < -influenceR - 250 ||
            Math.min(ay0, by0) > influenceR + 250
          ) {
            continue;
          }
          const segLen = Math.hypot(bx0 - ax0, by0 - ay0);
          const steps = Math.max(1, Math.min(48, Math.ceil(segLen / 40)));
          let prev = mapRailPoint(ax0, ay0);
          for (let sIdx = 1; sIdx <= steps; sIdx++) {
            const t = sIdx / steps;
            const cur = mapRailPoint(ax0 + (bx0 - ax0) * t, ay0 + (by0 - ay0) * t);
            const d2 = pointToSegmentDistSq(dxM, dyM, prev[0], prev[1], cur[0], cur[1]);
            if (d2 <= bestDeflectedRailDistSqM.now) {
              // Ignore segments strictly inside the station throat (those are handled by real rail-spur tracks above)
              const mx = (prev[0] + cur[0]) * 0.5 - hx;
              const my = (prev[1] + cur[1]) * 0.5 - hy;
              const side = la > 0 && lb > 0 ? (mx * ux + my * uy >= 0 ? 1 : -1) : la > 0 ? 1 : -1;
              const tLen = side > 0 ? la : lb;
              if (!hasThroat || mx * mx + my * my >= tLen * tLen) {
                bestDeflectedRailDistSqM.now = d2;
                bestDeflectedRail.now = rt;
              }
            }
            prev = cur;
          }
        }
      }
    }
  }
  const bestRoute: { now: Route | null } = { now: bestDeflectedRail.now };
  let bestRtD = bestDeflectedRail.now
    ? (Math.sqrt(bestDeflectedRailDistSqM.now) / meta.planetRadiusMeters * (180 / Math.PI)) ** 2
    : lineTolSq;
  for (const item of self.routeSegmentTree.search({
    minX: lon - lineTolLon,
    minY: lat - lineTolLat,
    maxX: lon + lineTolLon,
    maxY: lat + lineTolLat,
  })) {
    const { route, ax, ay, bx, by } = item.entity;
    if (route.medium === 'rail' && suppressedRailRouteIds.has(route.id)) continue;
    if (route.medium === 'land' && suppressedLandCityCenters.length > 0) {
      let insideHandOff = false;
      for (const sc of suppressedLandCityCenters) {
        const [lx, ly] = lonLatToLocalMeters(sc.lon, sc.lat, lon, lat, meta.planetRadiusMeters);
        if (Math.hypot(lx, ly) < sc.handOffR - 10) {
          insideHandOff = true;
          break;
        }
      }
      if (insideHandOff) continue;
    }
    const d = pointToSegmentDistSq(qLonScaled, lat, ax * cosLat, ay, bx * cosLat, by);
    if (d <= bestRtD) {
      bestRtD = d;
      bestRoute.now = route;
    }
  }
  const routeServiceKinds: { now: RailServiceKind[] | undefined } = { now: undefined };
  const routeHasExpress = { now: false };
  const railServices: { now: HitRailServiceSummary[] | undefined } = { now: undefined };
  if (bestRoute.now?.medium === 'rail') {
    const railHit = collectHitRailServices(self, bestRoute.now.id);
    routeServiceKinds.now = railHit.routeServiceKinds;
    routeHasExpress.now = railHit.routeHasExpress;
    railServices.now = railHit.railServices;
  }
  const resolvedBiome = surfaceOverrideBiome.now ?? BIOMES[cells.biomeId[cellId.now]!]!;
  const rawWaterbodyId = cells.waterbodyId[cellId.now] ?? -1;
  const waterbodyId = resolvedBiome === 'lake' && rawWaterbodyId >= 0 ? rawWaterbodyId : undefined;
  const waterbodyKind: 'ocean' | 'freshwater-lake' | 'saltwater-lake' | undefined =
    resolvedBiome === 'ocean'
      ? 'ocean'
      : resolvedBiome === 'lake'
        ? (self.waterbodyKindById.get(rawWaterbodyId) ?? 'freshwater-lake')
        : undefined;
  const isWater = resolvedBiome === 'ocean' || resolvedBiome === 'lake';
  const isDryGround = !isWater;
  const pid = resolvedBiome === 'ocean' ? 0 : cells.polityId[cellId.now]!;
  const provId = bestSettlement.now
    ? (bestSettlement.now.provinceId ?? cells.provinceId[cellId.now] ?? 0)
    : isWater
      ? 0
      : (cells.provinceId[cellId.now] ?? 0);
  const muniId = bestSettlement.now
    ? (bestSettlement.now.municipalityId ?? cells.municipalityId?.[cellId.now] ?? 0)
    : isWater
      ? 0
      : (cells.municipalityId?.[cellId.now] ?? 0);
  const cid = bestSettlement.now
    ? bestSettlement.now.cultureId
    : isDryGround
      ? cells.cultureId[cellId.now]!
      : 0;
  const cultures: Array<{ culture: Culture; share: number }> = [];
  if (bestSettlement.now) {
    for (const [k, v] of Object.entries(bestSettlement.now.cultureShares ?? {})) {
      if (v <= 0) continue;
      const c = self.cultureById.get(Number(k));
      if (c) cultures.push({ culture: c, share: v });
    }
    if (cultures.length === 0 && cid > 0) {
      const c = self.cultureById.get(cid);
      if (c) cultures.push({ culture: c, share: 1 });
    }
    cultures.sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
  } else if (isDryGround) {
    if (cells.cultureShareOffsets && cells.cultureShareOffsets.length === mesh.cellCount + 1) {
      const start = cells.cultureShareOffsets[cellId.now]!;
      const end = cells.cultureShareOffsets[cellId.now + 1]!;
      for (let k = start; k < end; k++) {
        const entryCid = cells.cultureShareIds[k]!;
        const w = cells.cultureShareWeights[k]! / 255;
        if (entryCid <= 0 || w <= 0) continue;
        const c = self.cultureById.get(entryCid);
        if (c) cultures.push({ culture: c, share: w });
      }
    }
    if (cultures.length === 0 && cid > 0) {
      const c = self.cultureById.get(cid);
      if (c) cultures.push({ culture: c, share: 1 });
    }
    cultures.sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
  }
  const substrateCulture: { now: { culture: Culture; strength: number } | null } = { now: null };
  if (isDryGround && cells.substrateCultureId && cells.substrateStrength) {
    const subCid = cells.substrateCultureId[cellId.now]!;
    const subStr = cells.substrateStrength[cellId.now]!;
    if (subCid > 0 && subStr > 0) {
      const subC = self.cultureById.get(subCid);
      if (subC) {
        substrateCulture.now = { culture: subC, strength: subStr / 255 };
      }
    }
  }
  const primaryReligion: { now: Religion | null } = { now: null };
  const secondaryReligion: { now: { religion: Religion; share: number } | null } = { now: null };
  const religions: Array<{ religion: Religion; share: number }> = [];
  return {
    bestRoute, cid, cultures, isDryGround, muniId, pid, primaryReligion, provId, railServices, religions, resolvedBiome,
    routeHasExpress, routeServiceKinds, secondaryReligion, substrateCulture, waterbodyId, waterbodyKind,
  };
}

export type SpatialQueryEngineQueryFeaturesAtProvId = ReturnType<typeof spatialQueryEngineQueryFeaturesAtProvId>;
