// `spatialQueryEngineQueryFeaturesAt`.
import type { HitTestResult } from './get-building-bboxes.js';
import { spatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import { spatialQueryEngineQueryFeaturesAtProvId } from './prov-id.js';
import { spatialQueryEngineQueryFeaturesAtRawLandUseCode } from './raw-land-use-code.js';
import { sampleContinuousSurfaceElevation } from './sample-surface-elevation.js';
import { spatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';
import type { SpatialQueryEngineQueryFeaturesAtArgs } from './spatial-query-engine-query-features-at-args.js';
import type { SpatialQueryEngine } from './spatial-query-engine.js';
import { classifySeismicHazard } from '@fantasy-maps/core';

import type { SpatialQueryEngineQueryFeaturesAtInBounds } from './in-bounds.js';
import type { SpatialQueryEngineQueryFeaturesAtProvId } from './prov-id.js';
import type { SpatialQueryEngineQueryFeaturesAtRawLandUseCode } from './raw-land-use-code.js';
import type { SpatialQueryEngineQueryFeaturesAtSHits } from './s-hits.js';

function buildOutOfBoundsOceanResult(
  self: SpatialQueryEngine,
  inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
  lon: number,
  lat: number,
): HitTestResult {
  const { cellId, cells, qNx, qNy } = inBoundsPart;
  const oceanCell = self.findClosestMatchingCell(qNx, qNy, (c) => cells.elevationMeters[c]! < 0);
  const refId = oceanCell >= 0 ? oceanCell : cellId.now;
  return {
    lon,
    lat,
    cellId: refId,
    elevationMeters:
      oceanCell >= 0 ? cells.elevationMeters[oceanCell]! : Math.min(-200, cells.elevationMeters[cellId.now]!),
    tempMeanC: cells.tempMeanC[refId]!,
    precipMm: cells.precipMm[refId]!,
    biome: 'ocean',
    waterbodyKind: 'ocean',
    polity: null,
    province: null,
    municipality: null,
    culture: null,
    cultures: [],
    substrateCulture: null,
    religion: null,
    secondaryReligion: null,
    religions: [],
    languages: [],
    settlement: null,
    ward: null,
    landmark: null,
    building: null,
    river: null,
    waterfall: null,
    route: null,
    volcano: null,
    ruralLandUse: 'none',
    ruralSite: null,
    periUrbanKind: null,
    periUrbanLabel: null,
    periUrbanForm: null,
    periUrbanGood: null,
    seismicHazard: 0,
    seismicHazardLevel: 'minimal',
    tectonicPlateName: null,
  };
}

function resolveHitElevation(
  self: SpatialQueryEngine,
  cellId: number,
  lon: number,
  lat: number,
  rawCellElev: number,
  resolvedBiome: string,
  surfaceOverrideBiome: string | null,
): number {
  if (surfaceOverrideBiome === 'ocean') return Math.min(-50, rawCellElev);
  if (resolvedBiome === 'ocean' || resolvedBiome === 'lake' || rawCellElev < 0) return rawCellElev;
  const smoothElev = sampleContinuousSurfaceElevation(self.state, cellId, lon, lat);
  return smoothElev >= 0 ? smoothElev : Math.max(0.5, rawCellElev);
}

function buildInBoundsHitResult(
  self: SpatialQueryEngine,
  lon: number,
  lat: number,
  inBoundsPart: SpatialQueryEngineQueryFeaturesAtInBounds,
  sHitsPart: SpatialQueryEngineQueryFeaturesAtSHits,
  provIdPart: SpatialQueryEngineQueryFeaturesAtProvId,
  rawLandUseCodePart: SpatialQueryEngineQueryFeaturesAtRawLandUseCode,
): HitTestResult {
  const { cellId, cells } = inBoundsPart;
  const {
    bestRiver, bestSettlement, hitBuilding, hitLandmark, hitPeriUrbanForm, hitPeriUrbanGood, hitPeriUrbanKind, hitPeriUrbanLabel,
    hitWard, surfaceOverrideBiome,
  } = sHitsPart;
  const {
    bestRoute, cid, cultures, muniId, pid, primaryReligion, provId, railServices, religions, resolvedBiome, routeHasExpress,
    routeServiceKinds, secondaryReligion, substrateCulture, waterbodyId, waterbodyKind,
  } = provIdPart;
  const { bestRuralSite, bestVolcano, bestWaterfall, languages, rawSeismic, ruralLandUse, tectonicPlateName } = rawLandUseCodePart;
  const riverMeta = bestRiver.now ? self.riverMetaById.get(bestRiver.now.id) : undefined;
  const elevationMeters = resolveHitElevation(
    self, cellId.now, lon, lat, cells.elevationMeters[cellId.now]!, resolvedBiome, surfaceOverrideBiome.now,
  );
  return {
    lon,
    lat,
    cellId: cellId.now,
    elevationMeters,
    tempMeanC: cells.tempMeanC[cellId.now]!,
    precipMm: cells.precipMm[cellId.now]!,
    biome: resolvedBiome,
    ...(waterbodyKind ? { waterbodyKind } : {}),
    ...(waterbodyId !== undefined ? { waterbodyId } : {}),
    polity: pid > 0 ? (self.polityById.get(pid) ?? null) : null,
    province: provId > 0 ? (self.provinceById.get(provId) ?? null) : null,
    municipality: muniId > 0 ? (self.municipalityById.get(muniId) ?? null) : null,
    culture: cid > 0 ? (self.cultureById.get(cid) ?? null) : null,
    cultures,
    substrateCulture: substrateCulture.now,
    religion: primaryReligion.now,
    secondaryReligion: secondaryReligion.now,
    religions,
    languages,
    settlement: bestSettlement.now,
    ward: hitWard.now,
    landmark: hitLandmark.now,
    building: hitBuilding.now,
    river: bestRiver.now,
    ...(riverMeta ? { riverMeta } : {}),
    waterfall: bestWaterfall.now,
    route: bestRoute.now,
    volcano: bestVolcano.now,
    ruralLandUse,
    ruralSite: bestRuralSite.now,
    periUrbanKind: hitPeriUrbanKind.now,
    periUrbanLabel: hitPeriUrbanLabel.now,
    periUrbanForm: hitPeriUrbanForm.now,
    periUrbanGood: hitPeriUrbanGood.now,
    seismicHazard: rawSeismic,
    seismicHazardLevel: classifySeismicHazard(rawSeismic),
    tectonicPlateName,
    ...(routeServiceKinds.now ? { routeServiceKinds: routeServiceKinds.now } : {}),
    ...(routeHasExpress.now ? { routeHasExpress: routeHasExpress.now } : {}),
    ...(railServices.now ? { railServices: railServices.now } : {}),
  };
}

/** `SpatialQueryEngine.queryFeaturesAt`. */
export function spatialQueryEngineQueryFeaturesAt(self: SpatialQueryEngine, lon: number, lat: number, zoom: number): HitTestResult {
  const args: SpatialQueryEngineQueryFeaturesAtArgs = { self, lon, lat, zoom };
  const inBoundsPart = spatialQueryEngineQueryFeaturesAtInBounds(args);
  if (!inBoundsPart.inBounds) {
    return buildOutOfBoundsOceanResult(self, inBoundsPart, lon, lat);
  }
  const sHitsPart = spatialQueryEngineQueryFeaturesAtSHits(args, inBoundsPart);
  const provIdPart = spatialQueryEngineQueryFeaturesAtProvId(args, inBoundsPart, sHitsPart);
  const rawLandUseCodePart = spatialQueryEngineQueryFeaturesAtRawLandUseCode(args, inBoundsPart, sHitsPart, provIdPart);
  return buildInBoundsHitResult(self, lon, lat, inBoundsPart, sHitsPart, provIdPart, rawLandUseCodePart);
}
