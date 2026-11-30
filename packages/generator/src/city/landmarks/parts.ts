import { placeCityLandmarksPartsBaseRadiusM } from './base-radius-m.js';
import { placeCityLandmarksPartsBesideStreet } from './beside-street.js';
import { placeCityLandmarksPartsBlock1 } from './block1.js';
import type { PlaceCityLandmarksCOREKINDS } from './core-kinds.js';
import type { PlaceCityLandmarksIsBlockedSpot } from './is-blocked-spot.js';
import { placeCityLandmarksPartsParts } from './parts-2.js';
import type { PlaceCityLandmarksArgs } from './place-city-landmarks-args.js';
import type { PlaceCityLandmarksPartsArgs } from './place-city-landmarks-parts-args.js';

/**
 * Part of `placeCityLandmarks`: the block at `item`, `itemWard`, `lmStyle`, `lmSpec`, `lmStyleIndex`, `wardRing` and what goes with them.
 */
export function placeCityLandmarksParts(
  args: PlaceCityLandmarksArgs, isBlockedSpotPart: PlaceCityLandmarksIsBlockedSpot, cORE_KINDSPart: PlaceCityLandmarksCOREKINDS,
  i: number,
): void {
  const given: PlaceCityLandmarksPartsArgs = { args, isBlockedSpotPart, cORE_KINDSPart, i };
  const baseRadiusMPart = placeCityLandmarksPartsBaseRadiusM(given);
  const { angle, center, ctx, item, pos, primaryAxisRad, railMode, stationBuilding, wardPart } = baseRadiusMPart;
  if (stationBuilding) {
    // The building stands on the town side behind the platforms, clear of everything the station
    // occupies over its length.
    railMode.now = stationBuilding.mode;
    pos.now = stationBuilding.center;
    angle.now = stationBuilding.angleRad;
  } else if (item.kind === 'skyport' && ctx.transitHubs.skyportHubMeters) {
    pos.now = [ctx.transitHubs.skyportHubMeters[0], ctx.transitHubs.skyportHubMeters[1]];
    angle.now = Math.atan2(pos.now[1] - center[1], pos.now[0] - center[0]);
  } else if (item.kind === 'teleportation-circle' && ctx.transitHubs.teleportHubMeters) {
    pos.now = [ctx.transitHubs.teleportHubMeters[0], ctx.transitHubs.teleportHubMeters[1]];
    angle.now = primaryAxisRad;
  } else if (item.kind === 'harbor' || item.kind === 'naval-yard') {
    const placeCityLandmarksPartsBlock1Out = placeCityLandmarksPartsBlock1(given, baseRadiusMPart);
    if (placeCityLandmarksPartsBlock1Out === 'return') return;
  } else if (
    item.kind === 'plaza' &&
    !ctx.isInRiver(wardPart.plazaCenter[0], wardPart.plazaCenter[1], 4)
  ) {
    pos.now = [wardPart.plazaCenter[0], wardPart.plazaCenter[1]];
  }
  if (!pos.now) {
    const placeCityLandmarksPartsBesideStreetOut = placeCityLandmarksPartsBesideStreet(given, baseRadiusMPart);
    if (placeCityLandmarksPartsBesideStreetOut === 'return') return;
  }
  const partsPart = placeCityLandmarksPartsParts(baseRadiusMPart);
}
