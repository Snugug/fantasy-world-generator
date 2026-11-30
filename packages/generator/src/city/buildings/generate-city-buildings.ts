// `generateCityBuildings`.
import type { CircleOccupancyGrid } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import type { WardPartitionResult } from '../wards-and-blocks.js';
import type { GenerateCityBuildingsArgs } from './generate-city-buildings-args.js';
import { cityBuildingsShed } from './shed.js';
import { cityBuildingsTryPlaceBuilding } from './try-place-building.js';
import type { CityBuildingFootprint, CityLandmarkFeature, Prng } from '@fantasy-maps/core';

export function generateCityBuildings(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  wardPart: WardPartitionResult,
  streets: StreetNetworkResult,
  wallsWater: WallsAndWaterResult,
  occupancy: CircleOccupancyGrid,
  rng: Prng,
  landmarks: ReadonlyArray<CityLandmarkFeature> = [],
): CityBuildingFootprint[] {
  const args: GenerateCityBuildingsArgs = { ctx, profile, wardPart, streets, wallsWater, occupancy, rng, landmarks };
  const tryPlaceBuildingPart = cityBuildingsTryPlaceBuilding(args);
  const shedPart = cityBuildingsShed(args, tryPlaceBuildingPart);
  const { buildings } = tryPlaceBuildingPart;
  return buildings;
}
