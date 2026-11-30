import type { BuildPeriUrbanBeltArgs } from './build-peri-urban-belt-args.js';

/** Part of `buildPeriUrbanBelt`: `settlement`, `state`, `biome`, `style`, `styleIndex`, `scaleBand` and what goes with them. */
export function periUrbanBeltSettlement(args: BuildPeriUrbanBeltArgs) {
  const { ctx } = args;
  const { settlement, state, biome, style, styleIndex, scaleBand, center, baseRadiusM } = ctx;
  return { baseRadiusM, biome, center, scaleBand, settlement, state, style, styleIndex };
}

export type PeriUrbanBeltSettlement = ReturnType<typeof periUrbanBeltSettlement>;
