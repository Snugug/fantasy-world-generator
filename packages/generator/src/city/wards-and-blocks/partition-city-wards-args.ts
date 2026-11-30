import type { CitySiteContext } from '../site-context.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { Prng } from '@fantasy-maps/core';

/** The arguments of `partitionCityWards`, as its parts take them. */
export interface PartitionCityWardsArgs {
  ctx: CitySiteContext;
  profile: CityStyleProfile;
  rng: Prng;
}
