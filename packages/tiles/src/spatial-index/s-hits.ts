import {
  type HitBuildingDetails,
  type HitLandmarkDetails,
  type HitWardDetails,
  pointInFlatRing,
  pointInRing,
  pointToSegmentDistSq,
} from './get-building-bboxes.js';
import { hitTestSettlementDetails } from './hit-test-settlement-details.js';
import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  type Biome,
  type CityGroundKind,
  degToRad,
  type River,
  type Route,
  type Settlement,
  type TradeGood,
  type WorldState,
} from '@fantasy-maps/core';

function reconcileCellWithSurfaceMasks(
  self: SpatialQueryEngine,
  cells: WorldState['cells'],
  cellId: { now: number },
  lon: number,
  lat: number,
  qNx: number,
  qNy: number,
): Biome | null {
  if (!self.hasLandmassPolygons) return null;
  const inLake = self.isPointInTree(lon, lat, self.lakeTree);
  const inDryLand = !inLake && self.isPointInTree(lon, lat, self.landmassTree);

  if (inDryLand) {
    if (cells.elevationMeters[cellId.now]! < 0 || cells.waterbodyId[cellId.now] !== -1) {
      const dryCid = self.findClosestMatchingCell(
        qNx,
        qNy,
        (c) => cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1,
      );
      if (dryCid >= 0) cellId.now = dryCid;
    }
    return null;
  }
  if (inLake) {
    if (cells.elevationMeters[cellId.now]! < 0 || cells.waterbodyId[cellId.now] === -1) {
      const lakeCid = self.findClosestMatchingCell(
        qNx,
        qNy,
        (c) => cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] !== -1,
      );
      if (lakeCid >= 0) {
        cellId.now = lakeCid;
      } else {
        return 'lake';
      }
    }
    return null;
  }
  // Point is over rendered map-ocean outside all landmass rings
  if (cells.elevationMeters[cellId.now]! >= 0) {
    const oceanCid = self.findClosestMatchingCell(
      qNx,
      qNy,
      (c) => cells.elevationMeters[c]! < 0,
    );
    if (oceanCid >= 0) {
      cellId.now = oceanCid;
    } else {
      return 'ocean';
    }
  }
  return null;
}

function findHitRiver(
  self: SpatialQueryEngine,
  lon: number,
  lat: number,
  cosLat: number,
  qLonScaled: number,
  lineTolLon: number,
  lineTolLat: number,
  lineTolSq: number,
): River | null {
  let bestRiver: River | null = null;
  let insideDryRiverIsland = false;
  for (const item of self.riverPolygonTree.search({ minX: lon, minY: lat, maxX: lon, maxY: lat })) {
    const { river, poly } = item.entity;
    if (!pointInFlatRing(lon, lat, poly.outerRing)) continue;
    let inIsland = false;
    for (let ii = 0; ii < poly.islands.length; ii++) {
      if (pointInFlatRing(lon, lat, poly.islands[ii]!)) {
        inIsland = true;
        break;
      }
    }
    if (inIsland) {
      insideDryRiverIsland = true;
    } else {
      bestRiver = river;
      insideDryRiverIsland = false;
      break;
    }
  }
  if (!bestRiver && !insideDryRiverIsland) {
    let bestRivD = lineTolSq;
    for (const item of self.riverSegmentTree.search({
      minX: lon - lineTolLon,
      minY: lat - lineTolLat,
      maxX: lon + lineTolLon,
      maxY: lat + lineTolLat,
    })) {
      const { river, ax, ay, bx, by } = item.entity;
      const d = pointToSegmentDistSq(qLonScaled, lat, ax * cosLat, ay, bx * cosLat, by);
      if (d <= bestRivD) {
        bestRivD = d;
        bestRiver = river;
      }
    }
  }
  return bestRiver;
}

/**
 * Part of `spatialQueryEngineQueryFeaturesAt`: `surfaceOverrideBiome`, `sHits`, `bestSettlement`, `tolSq`, `bestSDist`, `hitWard` and what goes with them.
 */
export function spatialQueryEngineQueryFeaturesAtSHits(
  args: SpatialQueryEngineQueryFeaturesAtArgs, inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
) {
  const { lat, lon, self, zoom } = args;
  const { cellId, cells, degTol, mesh, meta, qNx, qNy } = inBoundsPart;
  // Reconcile cellId strictly with the rendered WebGL2 landmass / lake / ocean stencil masks
  const surfaceOverrideBiome: { now: Biome | null } = {
    now: reconcileCellWithSurfaceMasks(self, cells, cellId, lon, lat, qNx, qNy),
  };
  // Settlement & street-level hit
  const sHits = self.settlementTree.search({
    minX: lon - degTol,
    minY: lat - degTol,
    maxX: lon + degTol,
    maxY: lat + degTol,
  });
  const bestSettlement: { now: Settlement | null } = { now: null };
  const tolSq = degTol * degTol;
  let bestSDist = Infinity;
  for (const item of sHits) {
    const d = (item.entity.lon - lon) ** 2 + (item.entity.lat - lat) ** 2;
    if ((d <= tolSq || pointInRing(lon, lat, item.entity.boundaryPolygon)) && d <= bestSDist) {
      bestSDist = d;
      bestSettlement.now = item.entity;
    }
  }
  const hitWard: { now: HitWardDetails | null } = { now: null };
  const hitLandmark: { now: HitLandmarkDetails | null } = { now: null };
  const hitBuilding: { now: HitBuildingDetails | null } = { now: null };
  const hitPeriUrbanKind: { now: CityGroundKind | null } = { now: null };
  const hitPeriUrbanLabel: { now: string | null } = { now: null };
  const hitPeriUrbanForm: { now: string | null } = { now: null };
  const hitPeriUrbanGood: { now: TradeGood | null } = { now: null };
  if (zoom >= 11 && sHits.length > 0) {
    hitTestSettlementDetails(self, sHits, lon, lat, meta.planetRadiusMeters, bestSettlement, {
      hitWard, hitLandmark, hitBuilding, hitPeriUrbanKind, hitPeriUrbanLabel, hitPeriUrbanForm, hitPeriUrbanGood,
    });
  }
  // Ensure settlement hits on coastal ports always reflect the settlement's dry-land cell
  if (
    bestSettlement.now &&
    bestSettlement.now.cellId < mesh.cellCount &&
    (cells.elevationMeters[cellId.now]! < 0 || surfaceOverrideBiome.now === 'ocean')
  ) {
    cellId.now = bestSettlement.now.cellId;
    surfaceOverrideBiome.now = null;
  }
  // River & Route hit: tight isotropic screen-pixel tolerance (~4.0 px at z >= 12, ~6.0 px zoomed out)
  // so roads and railways never swallow clicks on neighboring gardens, pastures, or buildings!
  const cosLat = Math.max(0.1, Math.cos(degToRad(lat)));
  const pxDegLat = 360 / (512 * 2 ** Math.max(1, zoom));
  const lineTolLat = Math.max(pxDegLat * (zoom >= 12 ? 4.0 : 6.0), 1e-5);
  const lineTolLon = lineTolLat / cosLat;
  const lineTolSq = lineTolLat * lineTolLat;
  const qLonScaled = lon * cosLat;
  const lineTolMeters = degToRad(lineTolLat) * meta.planetRadiusMeters;
  const bestRiver: { now: River | null } = {
    now: findHitRiver(self, lon, lat, cosLat, qLonScaled, lineTolLon, lineTolLat, lineTolSq),
  };
  // At z >= 11, cities deflect regional railways onto their physical station hub/axis and hand off
  // regional land highways at `roadHandOffRadiusM`. Hit-test deflected rail geometry & station tracks
  // directly instead of matching undeflected ghost polylines crossing gardens, fields, or blocks!
  const suppressedRailRouteIds = new Set<number>();
  const suppressedLandCityCenters: Array<{ lon: number; lat: number; handOffR: number }> = [];
  const bestDeflectedRail: { now: Route | null } = { now: null };
  const bestDeflectedRailDistSqM = { now: lineTolMeters * lineTolMeters };
  return {
    bestDeflectedRail, bestDeflectedRailDistSqM, bestRiver, bestSettlement, cosLat, hitBuilding, hitLandmark, hitPeriUrbanForm,
    hitPeriUrbanGood, hitPeriUrbanKind, hitPeriUrbanLabel, hitWard, lineTolLat, lineTolLon, lineTolSq, pxDegLat, qLonScaled, sHits,
    suppressedLandCityCenters, suppressedRailRouteIds, surfaceOverrideBiome,
  };
}

export type SpatialQueryEngineQueryFeaturesAtSHits = ReturnType<typeof spatialQueryEngineQueryFeaturesAtSHits>;
