import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { WallsAndWaterResult } from '../walls-and-water.js';
import type { CityBuildingFootprint, CityLandmarkFeature, Prng } from '@fantasy-maps/core';

/** The arguments of `buildPeriUrbanBelt`, as its parts take them. */
export interface BuildPeriUrbanBeltArgs {
  ctx: CitySiteContext;
  streets: StreetNetworkResult;
  wallsWater: WallsAndWaterResult;
  landmarks: ReadonlyArray<CityLandmarkFeature>;
  buildings: ReadonlyArray<CityBuildingFootprint>;
  rng: Prng;
}
