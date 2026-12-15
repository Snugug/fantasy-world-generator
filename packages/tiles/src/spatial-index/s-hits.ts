import {
  getBuildingBboxes,
  type HitBuildingDetails,
  type HitLandmarkDetails,
  type HitWardDetails,
  pointInFlatRing,
  pointInRing,
  pointToSegmentDistSq,
} from './get-building-bboxes.js';
import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import {
  type Biome,
  type CityGroundKind,
  degToRad,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  pointInQuantizedRing,
  type River,
  type Route,
  type Settlement,
  type TradeGood,
} from '@fantasy-maps/core';

/**
 * Part of `spatialQueryEngineQueryFeaturesAt`: `surfaceOverrideBiome`, `sHits`, `bestSettlement`, `tolSq`, `bestSDist`, `hitWard` and what goes with them.
 */
export function spatialQueryEngineQueryFeaturesAtSHits(
  args: SpatialQueryEngineQueryFeaturesAtArgs, inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
) {
  const { lat, lon, self, zoom } = args;
  const { cellId, cells, degTol, mesh, meta, qNx, qNy } = inBoundsPart;
  // Reconcile cellId strictly with the rendered WebGL2 landmass / lake / ocean stencil masks
  const surfaceOverrideBiome: { now: Biome | null } = { now: null };
  if (self.hasLandmassPolygons) {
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
    } else if (inLake) {
      if (cells.elevationMeters[cellId.now]! < 0 || cells.waterbodyId[cellId.now] === -1) {
        const lakeCid = self.findClosestMatchingCell(
          qNx,
          qNy,
          (c) => cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] !== -1,
        );
        if (lakeCid >= 0) {
          cellId.now = lakeCid;
        } else {
          surfaceOverrideBiome.now = 'lake';
        }
      }
    } else {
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
          surfaceOverrideBiome.now = 'ocean';
        }
      }
    }
  }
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
    const radiusM = meta.planetRadiusMeters;
    const ordered = bestSettlement.now
      ? [bestSettlement.now, ...sHits.map((i) => i.entity).filter((s) => s.id !== bestSettlement.now!.id)]
      : sHits
          .map((i) => i.entity)
          .sort((a, b) => (a.lon - lon) ** 2 + (a.lat - lat) ** 2 - ((b.lon - lon) ** 2 + (b.lat - lat) ** 2));

    for (const cand of ordered) {
      const geom = cand.realizedGeometry ?? self.resolveSettlementGeometry?.(self.state, cand) ?? null;
      if (!geom) continue;
      const [dxM, dyM] = lonLatToLocalMeters(cand.lon, cand.lat, lon, lat, radiusM);
      let [bMinX, bMinY, bMaxX, bMaxY] = geom.boundsMeters;
      if (geom.periUrban) {
        const pb = geom.periUrban.boundsMeters;
        if (pb[0] < bMinX) bMinX = pb[0];
        if (pb[1] < bMinY) bMinY = pb[1];
        if (pb[2] > bMaxX) bMaxX = pb[2];
        if (pb[3] > bMaxY) bMaxY = pb[3];
      }
      if (dxM < bMinX || dxM > bMaxX || dyM < bMinY || dyM > bMaxY) continue;

      for (let li = 0; li < geom.landmarks.length; li++) {
        const lm = geom.landmarks[li]!;
        const [lMinX, lMinY, lMaxX, lMaxY] = lm.boundsMeters;
        if (dxM < lMinX || dxM > lMaxX || dyM < lMinY || dyM > lMaxY) continue;
        let matched = false;
        for (let pi = 0; pi < lm.parts.length; pi++) {
          const part = lm.parts[pi]!;
          if (pointInQuantizedPolygon(dxM, dyM, part.ring, part.holes)) {
            matched = true;
            break;
          }
        }
        if (matched) {
          hitLandmark.now = {
            institutionId: lm.institutionId,
            kind: lm.kind,
            localizedLabel: lm.localizedLabel,
            scale: lm.scale,
            ...(lm.ruined ? { ruined: true } : {}),
          };
          break;
        }
      }

      if (!hitLandmark.now) {
        const bboxes = getBuildingBboxes(geom);
        for (let bi = 0; bi < geom.buildings.length; bi++) {
          const base = bi * 4;
          if (
            dxM < bboxes[base]! ||
            dxM > bboxes[base + 2]! ||
            dyM < bboxes[base + 1]! ||
            dyM > bboxes[base + 3]!
          ) {
            continue;
          }
          const b = geom.buildings[bi]!;
          if (pointInQuantizedPolygon(dxM, dyM, b.ring, b.holes)) {
            hitBuilding.now = {
              id: b.id,
              kind: b.kind,
              wardId: b.wardId,
              heightClass: b.heightClass,
            };
            break;
          }
        }
      }

      for (let wi = 0; wi < geom.wards.length; wi++) {
        const w = geom.wards[wi]!;
        if (pointInQuantizedRing(dxM, dyM, w.ring)) {
          const rawWard = cand.wards.find((sw) => sw.id === w.wardId);
          hitWard.now = {
            id: w.wardId,
            name: w.name,
            landUse: w.landUse,
            wealth: w.wealth,
            density: w.density,
            ...(rawWard?.cultureTag ? { cultureTag: rawWard.cultureTag } : {}),
            ...(rawWard?.cultureId !== undefined ? { cultureId: rawWard.cultureId } : {}),
          };
          break;
        }
      }

      if (!hitLandmark.now && !hitBuilding.now && geom.periUrban) {
        for (const pb of geom.periUrban.buildings) {
          if (pointInQuantizedPolygon(dxM, dyM, pb.ring, pb.holes)) {
            hitBuilding.now = {
              id: pb.id,
              kind: pb.kind,
              wardId: pb.wardId,
              heightClass: pb.heightClass,
            };
            break;
          }
        }
        for (let gi = geom.periUrban.groundAreas.length - 1; gi >= 0; gi--) {
          const pg = geom.periUrban.groundAreas[gi]!;
          if (pg.kind === 'canopy-zone') continue;
          if (pointInQuantizedPolygon(dxM, dyM, pg.ring, pg.holes)) {
            hitPeriUrbanKind.now = pg.kind;
            hitPeriUrbanLabel.now = pg.detailLabel ?? null;
            hitPeriUrbanForm.now = pg.parcelForm ?? null;
            hitPeriUrbanGood.now = pg.produceGood ?? null;
            break;
          }
        }
      }

      if (hitLandmark.now || hitBuilding.now || hitWard.now || hitPeriUrbanKind.now) {
        bestSettlement.now = cand;
        break;
      }
    }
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
  const lineTolMetersSq = lineTolMeters * lineTolMeters;
  const bestRiver: { now: River | null } = { now: null };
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
      bestRiver.now = river;
      insideDryRiverIsland = false;
      break;
    }
  }
  if (!bestRiver.now && !insideDryRiverIsland) {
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
        bestRiver.now = river;
      }
    }
  }
  // At z >= 11, cities deflect regional railways onto their physical station hub/axis and hand off
  // regional land highways at `roadHandOffRadiusM`. Hit-test deflected rail geometry & station tracks
  // directly instead of matching undeflected ghost polylines crossing gardens, fields, or blocks!
  const suppressedRailRouteIds = new Set<number>();
  const suppressedLandCityCenters: Array<{ lon: number; lat: number; handOffR: number }> = [];
  const bestDeflectedRail: { now: Route | null } = { now: null };
  const bestDeflectedRailDistSqM = { now: lineTolMetersSq };
  return {
    bestDeflectedRail, bestDeflectedRailDistSqM, bestRiver, bestSettlement, cosLat, hitBuilding, hitLandmark, hitPeriUrbanForm,
    hitPeriUrbanGood, hitPeriUrbanKind, hitPeriUrbanLabel, hitWard, lineTolLat, lineTolLon, lineTolSq, pxDegLat, qLonScaled, sHits,
    suppressedLandCityCenters, suppressedRailRouteIds, surfaceOverrideBiome,
  };
}

export type SpatialQueryEngineQueryFeaturesAtSHits = ReturnType<typeof spatialQueryEngineQueryFeaturesAtSHits>;
