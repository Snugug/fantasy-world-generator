// `buildCitySiteContext`.
import type { BuildCitySiteContextArgs } from './build-city-site-context-args.js';
import { citySiteContextDeflectLocalRailPolyline } from './deflect-local-rail-polyline.js';
import type { CitySiteContext } from './get-world-water-index.js';
import { citySiteContextIsInRiver } from './is-in-river.js';
import { citySiteContextPushGateEntry } from './push-gate-entry.js';
import { citySiteContextRoadConflictAt } from './road-conflict-at.js';
import { citySiteContextScanShoreRings } from './scan-shore-rings.js';
import { citySiteContextTransitHubs } from './transit-hubs.js';
import { citySiteContextWaterBearingRad } from './water-bearing-rad.js';
import { onForgetGround } from '../../terrain-ground.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

interface CachedSiteContext {
  routes: WorldState['routes'];
  rivers: WorldState['rivers'];
  railServices: WorldState['railServices'];
  sig: string;
  ctx: CitySiteContext;
}

function settlementSig(state: WorldState, s: Settlement): string {
  const domStyle = state.cultures.find((c) => c.id === s.cultureId)?.architecturalStyle ?? '';
  return JSON.stringify([
    s.lon,
    s.lat,
    s.population,
    s.administrativeTier,
    s.cultureId,
    domStyle,
    s.architecture,
    s.physicalForm,
    s.wards,
    s.institutions,
  ]);
}

const siteContextCache = new WeakMap<WorldState, WeakMap<Settlement, CachedSiteContext>>();
onForgetGround((state) => siteContextCache.delete(state));

export function buildCitySiteContext(state: WorldState, settlement: Settlement): CitySiteContext {
  const canCache = state.settlements.includes(settlement);
  let bySettlement = canCache ? siteContextCache.get(state) : undefined;
  const sig = canCache ? settlementSig(state, settlement) : '';
  if (canCache) {
    const hit = bySettlement?.get(settlement);
    if (
      hit &&
      hit.routes === state.routes &&
      hit.rivers === state.rivers &&
      hit.railServices === state.railServices &&
      hit.sig === sig
    ) {
      return hit.ctx;
    }
  }
  const args: BuildCitySiteContextArgs = { state, settlement };
  const isInRiverPart = citySiteContextIsInRiver(args);
  const scanShoreRingsPart = citySiteContextScanShoreRings(args, isInRiverPart);
  const waterBearingRadPart = citySiteContextWaterBearingRad(args, isInRiverPart, scanShoreRingsPart);
  const pushGateEntryPart = citySiteContextPushGateEntry(args, isInRiverPart, scanShoreRingsPart, waterBearingRadPart);
  const { hasRailHub } = pushGateEntryPart;
  if (hasRailHub) {
    citySiteContextRoadConflictAt(args, isInRiverPart, scanShoreRingsPart, waterBearingRadPart, pushGateEntryPart);
  }
  const deflectLocalRailPolylinePart = citySiteContextDeflectLocalRailPolyline(args, isInRiverPart, scanShoreRingsPart, waterBearingRadPart, pushGateEntryPart);
  const transitHubsPart = citySiteContextTransitHubs(args, isInRiverPart, scanShoreRingsPart, pushGateEntryPart, deflectLocalRailPolylinePart);
  const {
    allDry, baseRadiusM, biome, contourAngleRad, envelope, fullBoxDryLand, isDry, isInOceanOrLake, isInRiver, isInWater, lakeRings,
    landmassRings, localRiverRuns, localRivers, maxExtentM, palimpsest, sampleElevation, scaleBand, style, styleIndex, styleSpec,
    uphillAngleRad,
  } = isInRiverPart;
  const { center, dryEnvelope, railBranchCount, railServiceCount, railStationMode, shorelinePoints, waterBearingRad } = waterBearingRadPart;
  const { harborWaterfront, incomingRoads, landBearings, railBearings, railCorridors, waterBearings } = scanShoreRingsPart;
  const { isInsideEnvelope, primaryAxisRad, railHubAngleRad, railSideNormal, roadGateEntries, stationLayout } = pushGateEntryPart;
  const { deflectedRailCorridors } = deflectLocalRailPolylinePart;
  const { transitHubs } = transitHubsPart;
  const ctx: CitySiteContext = {
    state,
    settlement,
    style,
    styleIndex,
    styleSpec,
    palimpsest,
    scaleBand,
    biome,
    baseRadiusM: baseRadiusM.now,
    maxExtentM: maxExtentM.now,
    envelope: envelope.now,
    dryEnvelope: dryEnvelope.now,
    center: center.now,
    landmassRings,
    lakeRings,
    localRivers,
    localRiverRuns,
    incomingRoads,
    roadGateEntries,
    railCorridors,
    deflectedRailCorridors,
    railStationMode: railStationMode.now,
    railBranchCount,
    railServiceCount,
    railHubAngleRad: railHubAngleRad.now,
    railSideNormal: railSideNormal.now,
    station: stationLayout.now,
    harborWaterfront: harborWaterfront.now,
    transitHubs,
    landBearings,
    railBearings,
    waterBearings,
    primaryAxisRad: primaryAxisRad.now,
    waterBearingRad,
    shorelinePoints,
    uphillAngleRad,
    contourAngleRad,
    allDry,
    hasOceanOrLakeWater: !fullBoxDryLand,
    isInOceanOrLake,
    isInRiver,
    isInWater,
    isDry,
    isInsideEnvelope,
    sampleElevation,
  };
  if (canCache) {
    if (!bySettlement) siteContextCache.set(state, (bySettlement = new WeakMap()));
    bySettlement.set(settlement, {
      routes: state.routes,
      rivers: state.rivers,
      railServices: state.railServices,
      sig,
      ctx,
    });
  }
  return ctx;
}
