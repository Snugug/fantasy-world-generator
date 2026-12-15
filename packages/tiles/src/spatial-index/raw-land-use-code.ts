import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtProvId } from './prov-id.js';
import type { SpatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import {
  type Language,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  RURAL_LAND_USE_KINDS,
  type RuralLandUseKind,
  type RuralSite,
  type Volcano,
  type Waterfall,
} from '@fantasy-maps/core';

/**
 * Part of `spatialQueryEngineQueryFeaturesAt`: `markerTolLat`, `markerTolLon`, `markerTolSq`, `bestVolcano`, `bestRuralSite`, `rawLandUseCode` and what goes with them.
 */
export function spatialQueryEngineQueryFeaturesAtRawLandUseCode(
  args: SpatialQueryEngineQueryFeaturesAtArgs, inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits, provIdPart: SpatialQueryEngineQueryFeaturesAtProvId,
) {
  const { lat, lon, self, zoom } = args;
  const { cellId, cells, mesh, meta } = inBoundsPart;
  const {
    bestSettlement, cosLat, hitBuilding, hitPeriUrbanForm, hitPeriUrbanGood, hitPeriUrbanKind, hitPeriUrbanLabel, pxDegLat, qLonScaled,
  } = sHitsPart;
  const { isDryGround, primaryReligion, religions, resolvedBiome, secondaryReligion } = provIdPart;
  if (bestSettlement.now) {
    for (const [k, v] of Object.entries(bestSettlement.now.religionShares)) {
      if (v <= 0) continue;
      const r = self.religionById.get(Number(k));
      if (r) religions.push({ religion: r, share: v });
    }
    religions.sort((a, b) => b.share - a.share || a.religion.id - b.religion.id);
    primaryReligion.now = religions[0]?.religion ?? null;
    if (religions.length >= 2 && religions[1]!.share >= 0.1) {
      secondaryReligion.now = religions[1]!;
    }
  } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
    if (cells.religionShareOffsets.length === mesh.cellCount + 1) {
      const start = cells.religionShareOffsets[cellId.now]!;
      const end = cells.religionShareOffsets[cellId.now + 1]!;
      for (let k = start; k < end; k++) {
        const entryRid = cells.religionShareIds[k]!;
        const w = cells.religionShareWeights[k]! / 255;
        if (entryRid <= 0 || w <= 0) continue;
        const r = self.religionById.get(entryRid);
        if (r) religions.push({ religion: r, share: w });
      }
    }
    if (religions.length === 0) {
      const rid = cells.religionId[cellId.now]!;
      const pRel = rid > 0 ? self.religionById.get(rid) : undefined;
      if (pRel) religions.push({ religion: pRel, share: 1 });
    }
    primaryReligion.now = religions[0]?.religion ?? null;
    if (religions.length >= 2 && religions[1]!.share >= 0.1) {
      secondaryReligion.now = religions[1]!;
    }
  }
  // Volcano & Rural Site marker hit: true isotropic screen-pixel tolerance (~10 CSS px around drawn icons)
  // so clicking open ground hundreds of meters away at high zoom never gets swallowed by a distant site!
  const markerTolLat = Math.max(pxDegLat * 10.0, 1e-5);
  const markerTolLon = markerTolLat / cosLat;
  const markerTolSq = markerTolLat * markerTolLat;
  const bestVolcano: { now: Volcano | null } = { now: null };
  if ((self.state.volcanoes?.length ?? 0) > 0) {
    let bestVolcD = markerTolSq;
    for (const item of self.volcanoTree.search({
      minX: lon - markerTolLon,
      minY: lat - markerTolLat,
      maxX: lon + markerTolLon,
      maxY: lat + markerTolLat,
    })) {
      const v = item.entity;
      const d = (v.lon * cosLat - qLonScaled) ** 2 + (v.lat - lat) ** 2;
      if (d <= bestVolcD) {
        bestVolcD = d;
        bestVolcano.now = v;
      }
    }
  }
  const bestWaterfall: { now: Waterfall | null } = { now: null };
  if ((self.state.waterfalls?.length ?? 0) > 0) {
    let bestWfD = markerTolSq;
    for (const item of self.waterfallTree.search({
      minX: lon - markerTolLon,
      minY: lat - markerTolLat,
      maxX: lon + markerTolLon,
      maxY: lat + markerTolLat,
    })) {
      const wf = item.entity;
      const d = (wf.lon * cosLat - qLonScaled) ** 2 + (wf.lat - lat) ** 2;
      if (d <= bestWfD) {
        bestWfD = d;
        bestWaterfall.now = wf;
      }
    }
  }
  const bestRuralSite: { now: RuralSite | null } = { now: null };
  if ((self.state.ruralSites?.length ?? 0) > 0 && !bestSettlement.now) {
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
        const [dxM, dyM] = lonLatToLocalMeters(rs.lon, rs.lat, lon, lat, meta.planetRadiusMeters);
        const rGeom = self.resolveRuralSiteGeometry(self.state, rs);
        if (rGeom) {
          const [rMinX, rMinY, rMaxX, rMaxY] = rGeom.boundsMeters;
          if (dxM >= rMinX && dxM <= rMaxX && dyM >= rMinY && dyM <= rMaxY) {
            let hitShape = false;
            for (const b of rGeom.buildings) {
              if (pointInQuantizedPolygon(dxM, dyM, b.ring, b.holes)) {
                hitBuilding.now = {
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
                hitPeriUrbanKind.now = pg.kind;
                hitPeriUrbanLabel.now = pg.detailLabel ?? null;
                hitPeriUrbanForm.now = pg.parcelForm ?? null;
                hitPeriUrbanGood.now = pg.produceGood ?? null;
                hitShape = true;
                break;
              }
            }
            if (!hitShape) {
              for (const wa of rGeom.waterAreas) {
                if (pointInQuantizedPolygon(dxM, dyM, wa.ring, wa.holes)) {
                  hitShape = true;
                  break;
                }
              }
            }
            if (hitShape) {
              bestRuralSite.now = rs;
              break;
            }
          }
        }
      }
      // Marker-center proximity (~10 CSS px): covers both zoomed-out icons and exact center-point hits
      if (d <= markerTolSq && d < bestRsD) {
        bestRsD = d;
        bestRuralSite.now = rs;
      }
    }
  }
  const rawLandUseCode =
    isDryGround && cells.ruralLandUse && cellId.now < cells.ruralLandUse.length
      ? cells.ruralLandUse[cellId.now]!
      : 0;
  const ruralLandUse: RuralLandUseKind =
    RURAL_LAND_USE_KINDS[rawLandUseCode] ?? 'none';
  const rawSeismic = cells.seismicHazard?.[cellId.now] ?? 0;
  const rawPlateId = cells.plateId?.[cellId.now] ?? 0;
  const tectonicPlateName = rawPlateId > 0 ? (self.plateById.get(rawPlateId)?.name ?? null) : null;
  const languages: Array<{ language: Language; share: number }> = [];
  if (bestSettlement.now) {
    for (const [k, v] of Object.entries(bestSettlement.now.languageShares ?? {})) {
      if (v <= 0) continue;
      const l = self.languageById.get(Number(k));
      if (l) languages.push({ language: l, share: v });
    }
    languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  } else if (resolvedBiome !== 'ocean' && resolvedBiome !== 'lake') {
    if (cells.languageShareOffsets && cells.languageShareOffsets.length === mesh.cellCount + 1) {
      const start = cells.languageShareOffsets[cellId.now]!;
      const end = cells.languageShareOffsets[cellId.now + 1]!;
      for (let k = start; k < end; k++) {
        const entryLid = cells.languageShareIds[k]!;
        const w = cells.languageShareWeights[k]! / 255;
        if (entryLid <= 0 || w <= 0) continue;
        const l = self.languageById.get(entryLid);
        if (l) languages.push({ language: l, share: w });
      }
    }
    if (languages.length === 0 && cells.languageId) {
      const lid = cells.languageId[cellId.now]!;
      const pLang = lid > 0 ? self.languageById.get(lid) : undefined;
      if (pLang) languages.push({ language: pLang, share: 1 });
    }
    languages.sort((a, b) => b.share - a.share || a.language.id - b.language.id);
  }
  return { bestRuralSite, bestVolcano, bestWaterfall, languages, rawSeismic, ruralLandUse, tectonicPlateName };
}

export type SpatialQueryEngineQueryFeaturesAtRawLandUseCode = ReturnType<typeof spatialQueryEngineQueryFeaturesAtRawLandUseCode>;
