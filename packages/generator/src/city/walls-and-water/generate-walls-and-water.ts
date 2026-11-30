// `generateWallsAndWater`.
import type { CitySiteContext } from '../site-context.js';
import type { StreetNetworkResult } from '../street-networks.js';
import type { CityStyleProfile } from '../style-profiles.js';
import type { WallsAndWaterResult } from './build-wall-circuit-ring.js';
import type { GenerateWallsAndWaterArgs } from './generate-walls-and-water-args.js';
import { wallsAndWaterIsNearRoadOrRailCorridor } from './is-near-road-or-rail-corridor.js';
import { wallsAndWaterPushWaterArea } from './push-water-area.js';
import { wallsAndWaterStep3 } from './step3.js';
import type { Prng } from '@fantasy-maps/core';

export function generateWallsAndWater(
  ctx: CitySiteContext,
  profile: CityStyleProfile,
  streets: StreetNetworkResult,
  rng: Prng,
): WallsAndWaterResult {
  const args: GenerateWallsAndWaterArgs = { ctx, profile, streets, rng };
  const isNearRoadOrRailCorridorPart = wallsAndWaterIsNearRoadOrRailCorridor(args);
  const pushWaterAreaPart = wallsAndWaterPushWaterArea(args, isNearRoadOrRailCorridorPart);
  const step3Part = wallsAndWaterStep3(args, isNearRoadOrRailCorridorPart, pushWaterAreaPart);
  const { fortNodes, wallRadii, walls, waterAreaRings, waterAreas, waterLines } = isNearRoadOrRailCorridorPart;
  return { walls, fortNodes, waterAreas, waterLines, wallRadii, waterAreaRings };
}
