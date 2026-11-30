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
import type { Settlement, WorldState } from '@fantasy-maps/core';

export function buildCitySiteContext(state: WorldState, settlement: Settlement): CitySiteContext {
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
  return {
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
}
