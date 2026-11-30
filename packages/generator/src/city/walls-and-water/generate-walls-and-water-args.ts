import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { Prng } from '@fantasy-maps/core';

/** The arguments of `generateWallsAndWater`, as its parts take them. */
export interface GenerateWallsAndWaterArgs {
  ctx: CitySiteContext;
  profile: CityStyleProfile;
  streets: StreetNetworkResult;
  rng: Prng;
}
