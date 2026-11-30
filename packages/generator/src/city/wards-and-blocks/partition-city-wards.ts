// `partitionCityWards`.
import type { CitySiteContext } from '../site-context.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { WardPartitionResult } from './choose-ward-seed.js';
import type { PartitionCityWardsArgs } from './partition-city-wards-args.js';
import { partitionCityWardsSeeds } from './seeds.js';
import { partitionCityWardsStep2 } from './step2.js';
import type { Prng } from '@fantasy-maps/core';

export function partitionCityWards(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  rng: Prng,
): WardPartitionResult {
  const args: PartitionCityWardsArgs = { ctx, profile, rng };
  const seedsPart = partitionCityWardsSeeds(args);
  const step2Part = partitionCityWardsStep2(args, seedsPart);
  const { groundAreas, plaza, wardRingsById, wards } = seedsPart;
  return {
    wards,
    wardRingsById,
    groundAreas,
    plazaCenter: ctx.center,
    plazaRadiusM: plaza.radiusM,
    plazaRing: plaza.ring,
  };
}
