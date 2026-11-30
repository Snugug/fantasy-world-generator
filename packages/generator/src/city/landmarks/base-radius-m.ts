import { polygonCentroid, type Pt } from '../geom-helpers.js';
import type { PlaceCityLandmarksPartsArgs } from './place-city-landmarks-parts-args.js';
import { railStationBuilding } from './rail-station-building.js';
import { scaleSizeMeters } from './street-segment-index.js';

/** Part of `placeCityLandmarksParts`: `ctx`, `occupancy`, `rng`, `wardPart`, `baseRadiusM`, `center` and what goes with them. */
export function placeCityLandmarksPartsBaseRadiusM(given: PlaceCityLandmarksPartsArgs) {
  const { args, cORE_KINDSPart, i, isBlockedSpotPart } = given;
  const { ctx, occupancy, rng, wardPart } = args;
  const {
    baseRadiusM, center, clearOfStreets, distToFreshwaterRiverBank, isBlockedSpot, isNearOceanHarbor, landmarks, lmSeq,
    mainStreetAnchors, pending, primaryAxisRad, reachOf, streetAnchors, streetIndex,
  } = isBlockedSpotPart;
  const { CORE_KINDS, OUTER_KINDS, wardById } = cORE_KINDSPart;
  const item = pending[i]!;
  const itemWard = wardById.get(item.wardId);
  const lmStyle = ctx.palimpsest.landmarkStyle(item.kind, itemWard);
  const lmSpec = ctx.palimpsest.landmarkStyleSpec(item.kind, itemWard);
  const lmStyleIndex = ctx.palimpsest.landmarkStyleIndex(item.kind, itemWard);
  const wardRing =
    wardPart.wardRingsById.get(item.wardId) ??
    wardPart.wardRingsById.values().next().value ??
    ctx.dryEnvelope;
  const wardCenter = polygonCentroid(wardRing);
  const s = scaleSizeMeters(item.scale, lmSpec.tileAnchor.footprintScaleMultiplier);
  const radius = s * 0.72;
  const pos: { now: Pt | null } = { now: null };
  const angle = { now: primaryAxisRad };
  const railMode: { now: 'terminus' | 'through' | 'central' } = { now: 'terminus' };
  const stationBuilding = item.kind === 'rail-station' ? railStationBuilding(ctx) : null;
  return {
    CORE_KINDS, OUTER_KINDS, angle, baseRadiusM, center, clearOfStreets, ctx, distToFreshwaterRiverBank, isBlockedSpot,
    isNearOceanHarbor, item, itemWard, landmarks, lmSeq, lmSpec, lmStyle, lmStyleIndex, mainStreetAnchors, occupancy, pos,
    primaryAxisRad, radius, railMode, reachOf, rng, s, stationBuilding, streetAnchors, streetIndex, wardCenter, wardPart, wardRing,
  };
}

export type PlaceCityLandmarksPartsBaseRadiusM = ReturnType<typeof placeCityLandmarksPartsBaseRadiusM>;
