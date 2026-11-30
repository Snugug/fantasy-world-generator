import type { CircleOccupancyGrid } from '../geom-helpers.js';
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import type { WardPartitionResult } from '../wards-and-blocks.js';
import type { Prng } from '@fantasy-maps/core';

/** The arguments of `placeCityLandmarks`, as its parts take them. */
export interface PlaceCityLandmarksArgs {
  ctx: CitySiteContext;
  _profile: CityStyleProfile;
  wardPart: WardPartitionResult;
  streets: StreetNetworkResult;
  wallsWater: WallsAndWaterResult;
  occupancy: CircleOccupancyGrid;
  rng: Prng;
}
