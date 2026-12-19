import { collectHitRailServices } from './build-river-meta-index.js';
import { type HitRailServiceSummary, pointToSegmentDistSq } from './get-building-bboxes.js';
import { hitTestDeflectedCityRail } from './hit-test-deflected-rail.js';
import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  BIOMES,
  type Culture,
  lonLatToLocalMeters,
  type RailServiceKind,
  type Religion,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';

function findBestRoute(
  self: SpatialQueryEngine,
  lon: number,
  lat: number,
  cosLat: number,
  qLonScaled: number,
  lineTolLon: number,
  lineTolLat: number,
  lineTolSq: number,
  planetRadiusMeters: number,
  bestDeflectedRail: Route | null,
  bestDeflectedRailDistSqM: number,
  suppressedRailRouteIds: Set<number>,
  suppressedLandCityCenters: Array<{ lon: number; lat: number; handOffR: number }>,
): Route | null {
  let bestRoute: Route | null = bestDeflectedRail;
  let bestRtD = bestDeflectedRail
    ? ((Math.sqrt(bestDeflectedRailDistSqM) / planetRadiusMeters) * (180 / Math.PI)) ** 2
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
        const [lx, ly] = lonLatToLocalMeters(sc.lon, sc.lat, lon, lat, planetRadiusMeters);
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
      bestRoute = route;
    }
  }
  return bestRoute;
}

function resolveCultureShares(
  self: SpatialQueryEngine,
  cells: WorldState['cells'],
  cellCount: number,
  cellId: number,
  bestSettlement: Settlement | null,
  isDryGround: boolean,
  cid: number,
): Array<{ culture: Culture; share: number }> {
  const cultures: Array<{ culture: Culture; share: number }> = [];
  if (bestSettlement) {
    for (const [k, v] of Object.entries(bestSettlement.cultureShares ?? {})) {
      if (v <= 0) continue;
      const c = self.cultureById.get(Number(k));
      if (c) cultures.push({ culture: c, share: v });
    }
  } else if (isDryGround) {
    if (cells.cultureShareOffsets && cells.cultureShareOffsets.length === cellCount + 1) {
      const start = cells.cultureShareOffsets[cellId]!;
      const end = cells.cultureShareOffsets[cellId + 1]!;
      for (let k = start; k < end; k++) {
        const entryCid = cells.cultureShareIds[k]!;
        const w = cells.cultureShareWeights[k]! / 255;
        if (entryCid <= 0 || w <= 0) continue;
        const c = self.cultureById.get(entryCid);
        if (c) cultures.push({ culture: c, share: w });
      }
    }
  } else {
    return cultures;
  }
  if (cultures.length === 0 && cid > 0) {
    const c = self.cultureById.get(cid);
    if (c) cultures.push({ culture: c, share: 1 });
  }
  cultures.sort((a, b) => b.share - a.share || a.culture.id - b.culture.id);
  return cultures;
}

function resolveSubstrateCulture(
  self: SpatialQueryEngine,
  cells: WorldState['cells'],
  cellId: number,
  isDryGround: boolean,
): { culture: Culture; strength: number } | null {
  if (!isDryGround || !cells.substrateCultureId || !cells.substrateStrength) return null;
  const subCid = cells.substrateCultureId[cellId]!;
  const subStr = cells.substrateStrength[cellId]!;
  if (subCid <= 0 || subStr <= 0) return null;
  const subC = self.cultureById.get(subCid);
  return subC ? { culture: subC, strength: subStr / 255 } : null;
}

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
    hitTestDeflectedCityRail(
      self, sHits, lon, lat, meta.planetRadiusMeters,
      suppressedLandCityCenters, suppressedRailRouteIds, bestDeflectedRail, bestDeflectedRailDistSqM,
    );
  }
  const bestRoute: { now: Route | null } = {
    now: findBestRoute(
      self, lon, lat, cosLat, qLonScaled, lineTolLon, lineTolLat, lineTolSq, meta.planetRadiusMeters,
      bestDeflectedRail.now, bestDeflectedRailDistSqM.now, suppressedRailRouteIds, suppressedLandCityCenters,
    ),
  };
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
    : isWater ? 0 : (cells.provinceId[cellId.now] ?? 0);
  const muniId = bestSettlement.now
    ? (bestSettlement.now.municipalityId ?? cells.municipalityId?.[cellId.now] ?? 0)
    : isWater ? 0 : (cells.municipalityId?.[cellId.now] ?? 0);
  const cid = bestSettlement.now ? bestSettlement.now.cultureId : isDryGround ? cells.cultureId[cellId.now]! : 0;
  const cultures = resolveCultureShares(self, cells, mesh.cellCount, cellId.now, bestSettlement.now, isDryGround, cid);
  const substrateCulture = { now: resolveSubstrateCulture(self, cells, cellId.now, isDryGround) };
  const primaryReligion: { now: Religion | null } = { now: null };
  const secondaryReligion: { now: { religion: Religion; share: number } | null } = { now: null };
  const religions: Array<{ religion: Religion; share: number }> = [];
  return {
    bestRoute, cid, cultures, isDryGround, muniId, pid, primaryReligion, provId, railServices, religions, resolvedBiome,
    routeHasExpress, routeServiceKinds, secondaryReligion, substrateCulture, waterbodyId, waterbodyKind,
  };
}

export type SpatialQueryEngineQueryFeaturesAtProvId = ReturnType<typeof spatialQueryEngineQueryFeaturesAtProvId>;
