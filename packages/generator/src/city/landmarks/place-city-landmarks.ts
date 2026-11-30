// `placeCityLandmarks`.
import type { CircleOccupancyGrid } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import type { WardPartitionResult } from '../wards-and-blocks.js';
import { placeCityLandmarksCOREKINDS } from './core-kinds.js';
import { placeCityLandmarksIsBlockedSpot } from './is-blocked-spot.js';
import { placeCityLandmarksParts } from './parts.js';
import type { PlaceCityLandmarksArgs } from './place-city-landmarks-args.js';
import { placeCityLandmarksPlaceCityLandmarksPart3 } from './place-city-landmarks-part3.js';
import type { CityLandmarkFeature, Prng } from '@fantasy-maps/core';

export function placeCityLandmarks(
  ctx: CitySiteContext,
  _profile: CityStyleProfile,
  wardPart: WardPartitionResult,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  occupancy: CircleOccupancyGrid,
  rng: Prng,
): CityLandmarkFeature[] {
  const args: PlaceCityLandmarksArgs = { ctx, _profile, wardPart, streets, wallsWater, occupancy, rng };
  const isBlockedSpotPart = placeCityLandmarksIsBlockedSpot(args);
  const cORE_KINDSPart = placeCityLandmarksCOREKINDS(isBlockedSpotPart);
  const { pending } = isBlockedSpotPart;
  for (let i = 0; i < pending.length; i++) {
    placeCityLandmarksParts(args, isBlockedSpotPart, cORE_KINDSPart, i);
  }
  const placeCityLandmarksPart3Part = placeCityLandmarksPlaceCityLandmarksPart3(args, isBlockedSpotPart);
  const { landmarks } = isBlockedSpotPart;
  return landmarks;
}
