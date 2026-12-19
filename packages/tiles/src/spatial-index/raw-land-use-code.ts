import type { IndexedEntity } from './get-building-bboxes.js';
import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtProvId } from './prov-id.js';
import type { SpatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import {
  type Biome,
  type Language,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  RURAL_LAND_USE_KINDS,
  type RuralLandUseKind,
  type RuralSite,
  type RealizedRuralSiteGeometry,
  type Settlement,
  type Volcano,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import type { StaticBBoxIndex } from './bbox-index.js';

function resolveReligionShares(
  self: SpatialQueryEngine,
  cells: WorldState['cells'],
  cellCount: number,
  cellId: number,
  bestSettlement: Settlement | null,
  resolvedBiome: Biome,
  provIdPart: SpatialQueryEngineQueryFeaturesAtProvId,
): void {
  const { primaryReligion, religions, secondaryReligion } = provIdPart;
  if (bestSettlement) {
    for (const [k, v] of Object.entries(bestSettlement.religionShares)) {
      if (v <= 0) continue;
      const r = self.religionById.get(Number(k));
      if (r) religions.push({ religion: r, share: v });
    }
    religions.sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
  } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
    if (cells.religionShareOffsets.length === cellCount + 1) {
      const start = cells.religionShareOffsets[cellId]!;
      const end = cells.religionShareOffsets[cellId + 1]!;
      for (let k = start; k < end; k++) {
        const entryRid = cells.religionShareIds[k]!;
        const w = cells.religionShareWeights[k]! / 255;
        if (entryRid <= 0 || w <= 0) continue;
        const r = self.religionById.get(entryRid);
        if (r) religions.push({ religion: r, share: w });
      }
    }
    if (religions.length === 0) {
      const rid = cells.religionId[cellId]!;
      const pRel = rid > 0 ? self.religionById.get(rid) : undefined;
      if (pRel) religions.push({ religion: pRel, share: 1 });
    }
  } else {
    return;
  }
  primaryReligion.now = religions[0]?.religion ?? null;
  if (religions.length >= 2 && religions[1]!.share >= 0.1) {
    secondaryReligion.now = religions[1]!;
  }
}

function findClosestMarker<T extends { lon: number; lat: number }>(
  tree: StaticBBoxIndex<IndexedEntity<T>>,
  lon: number,
  lat: number,
  cosLat: number,
  qLonScaled: number,
  markerTolLon: number,
  markerTolLat: number,
  markerTolSq: number,
): T | null {
  let best: T | null = null;
  let bestD = markerTolSq;
  for (const item of tree.search({
    minX: lon - markerTolLon,
    minY: lat - markerTolLat,
    maxX: lon + markerTolLon,
    maxY: lat + markerTolLat,
  })) {
    const e = item.entity;
    const d = (e.lon * cosLat - qLonScaled) ** 2 + (e.lat - lat) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

function hitTestRuralSiteShape(
  rGeom: RealizedRuralSiteGeometry,
  dxM: number,
  dyM: number,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits,
): boolean {
  const [rMinX, rMinY, rMaxX, rMaxY] = rGeom.boundsMeters;
  if (dxM < rMinX || dxM > rMaxX || dyM < rMinY || dyM > rMaxY) return false;
  let hitShape = false;
  for (const b of rGeom.buildings) {
    if (pointInQuantizedPolygon(dxM, dyM, b.ring, b.holes)) {
      sHitsPart.hitBuilding.now = {
        id: b.id,
        kind: b.kind,
        wardId: b.wardId,
        heightClass: b.heightClass,
      };
      hitShape = true;
      break;
    }
  }
  for (let gi = rGeom.groundAreas.length - 1; gi >= 0; gi--) {
    const pg = rGeom.groundAreas[gi]!;
    if (pg.kind === 'canopy-zone') continue;
    if (pointInQuantizedPolygon(dxM, dyM, pg.ring, pg.holes)) {
      sHitsPart.hitPeriUrbanKind.now = pg.kind;
      sHitsPart.hitPeriUrbanLabel.now = pg.detailLabel ?? null;
      sHitsPart.hitPeriUrbanForm.now = pg.parcelForm ?? null;
      sHitsPart.hitPeriUrbanGood.now = pg.produceGood ?? null;
      hitShape = true;
      break;
    }
  }
  if (!hitShape) {
    for (const wa of rGeom.waterAreas) {
      if (pointInQuantizedPolygon(dxM, dyM, wa.ring, wa.holes)) return true;
    }
  }
  return hitShape;
}

function findBestRuralSite(
  args: SpatialQueryEngineQueryFeaturesAtArgs,
  planetRadiusMeters: number,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits,
  markerTolLon: number,
  markerTolLat: number,
  markerTolSq: number,
): RuralSite | null {
  const { lat, lon, self, zoom } = args;
  const { bestSettlement, cosLat, qLonScaled } = sHitsPart;
  if ((self.state.ruralSites?.length ?? 0) === 0 || bestSettlement.now) return null;
  let bestSite: RuralSite | null = null;
  let bestRsD = Infinity;
  const rsHits = self.ruralSiteTree.search({
    minX: lon - markerTolLon,
    minY: lat - markerTolLat,
    maxX: lon + markerTolLon,
    maxY: lat + markerTolLat,
  });
  for (const item of rsHits) {
    const rs = item.entity;
    const d = (rs.lon * cosLat - qLonScaled) ** 2 + (rs.lat - lat) ** 2;
    if (zoom >= 10 && self.resolveRuralSiteGeometry) {
      const [dxM, dyM] = lonLatToLocalMeters(rs.lon, rs.lat, lon, lat, planetRadiusMeters);
      const rGeom = self.resolveRuralSiteGeometry(self.state, rs);
      if (rGeom && hitTestRuralSiteShape(rGeom, dxM, dyM, sHitsPart)) {
        return rs;
      }
    }
    // Marker-center proximity (~10 CSS px): covers both zoomed-out icons and exact center-point hits
    if (d <= markerTolSq && d < bestRsD) {
      bestRsD = d;
      bestSite = rs;
    }
  }
  return bestSite;
}

function resolveLanguageShares(
  self: SpatialQueryEngine,
  cells: WorldState['cells'],
  cellCount: number,
  cellId: number,
  bestSettlement: Settlement | null,
  resolvedBiome: Biome,
): Array<{ language: Language; share: number }> {
  const languages: Array<{ language: Language; share: number }> = [];
  if (bestSettlement) {
    for (const [k, v] of Object.entries(bestSettlement.languageShares ?? {})) {
      if (v <= 0) continue;
      const l = self.languageById.get(Number(k));
      if (l) languages.push({ language: l, share: v });
    }
    languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
    if (cells.languageShareOffsets && cells.languageShareOffsets.length === cellCount + 1) {
      const start = cells.languageShareOffsets[cellId]!;
      const end = cells.languageShareOffsets[cellId + 1]!;
      for (let k = start; k < end; k++) {
        const entryLid = cells.languageShareIds[k]!;
        const w = cells.languageShareWeights[k]! / 255;
        if (entryLid <= 0 || w <= 0) continue;
        const l = self.languageById.get(entryLid);
        if (l) languages.push({ language: l, share: w });
      }
    }
    if (languages.length === 0 && cells.languageId) {
      const lid = cells.languageId[cellId]!;
      const pLang = lid > 0 ? self.languageById.get(lid) : undefined;
      if (pLang) languages.push({ language: pLang, share: 1 });
    }
    languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  }
  return languages;
}

/**
 * Part of `spatialQueryEngineQueryFeaturesAt`: `markerTolLat`, `markerTolLon`, `markerTolSq`, `bestVolcano`, `bestRuralSite`, `rawLandUseCode` and what goes with them.
 */
export function spatialQueryEngineQueryFeaturesAtRawLandUseCode(
  args: SpatialQueryEngineQueryFeaturesAtArgs, inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits, provIdPart: SpatialQueryEngineQueryFeaturesAtProvId,
) {
  const { lat, lon, self } = args;
  const { cellId, cells, mesh, meta } = inBoundsPart;
  const { bestSettlement, cosLat, pxDegLat, qLonScaled } = sHitsPart;
  const { isDryGround, resolvedBiome } = provIdPart;
  resolveReligionShares(self, cells, mesh.cellCount, cellId.now, bestSettlement.now, resolvedBiome, provIdPart);

  // Volcano & Rural Site marker hit: true isotropic screen-pixel tolerance (~10 CSS px around drawn icons)
  // so clicking open ground hundreds of meters away at high zoom never gets swallowed by a distant site!
  const markerTolLat = Math.max(pxDegLat * 10.0, 1e-5);
  const markerTolLon = markerTolLat / cosLat;
  const markerTolSq = markerTolLat * markerTolLat;
  const bestVolcano: { now: Volcano | null } = {
    now: (self.state.volcanoes?.length ?? 0) > 0
      ? findClosestMarker(self.volcanoTree, lon, lat, cosLat, qLonScaled, markerTolLon, markerTolLat, markerTolSq)
      : null,
  };
  const bestWaterfall: { now: Waterfall | null } = {
    now: (self.state.waterfalls?.length ?? 0) > 0
      ? findClosestMarker(self.waterfallTree, lon, lat, cosLat, qLonScaled, markerTolLon, markerTolLat, markerTolSq)
      : null,
  };
  const bestRuralSite: { now: RuralSite | null } = {
    now: findBestRuralSite(args, meta.planetRadiusMeters, sHitsPart, markerTolLon, markerTolLat, markerTolSq),
  };
  const rawLandUseCode =
    isDryGround && cells.ruralLandUse && cellId.now < cells.ruralLandUse.length
      ? cells.ruralLandUse[cellId.now]!
      : 0;
  const ruralLandUse: RuralLandUseKind = RURAL_LAND_USE_KINDS[rawLandUseCode] ?? 'none';
  const rawSeismic = cells.seismicHazard?.[cellId.now] ?? 0;
  const rawPlateId = cells.plateId?.[cellId.now] ?? 0;
  const tectonicPlateName = rawPlateId > 0 ? (self.plateById.get(rawPlateId)?.name ?? null) : null;
  const languages = resolveLanguageShares(self, cells, mesh.cellCount, cellId.now, bestSettlement.now, resolvedBiome);
  return { bestRuralSite, bestVolcano, bestWaterfall, languages, rawSeismic, ruralLandUse, tectonicPlateName };
}

export type SpatialQueryEngineQueryFeaturesAtRawLandUseCode = ReturnType<typeof spatialQueryEngineQueryFeaturesAtRawLandUseCode>;
