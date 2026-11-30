import type { HeightmapGenerator } from './heightmap-generator.js';
import type { Prng, WorldMeta } from '@fantasy-maps/core';

/** The arguments of `runTemplateScript`, as its parts take them. */
export interface RunTemplateScriptArgs {
  gen: HeightmapGenerator;
  meta: WorldMeta;
  rng: Prng;
}
