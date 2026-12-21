import { BIOMES_CLIMATE_STYLE } from './biomes-climate.js';
import { CLEAN_ATLAS_STYLE } from './clean-atlas.js';
import { FANTASY_PARCHMENT_STYLE } from './fantasy-parchment.js';
import { HYPSOMETRIC_RELIEF_STYLE } from './hypsometric-relief.js';
import type { MapStyleSpec } from './types.js';

export * from './types.js';
export { CLEAN_ATLAS_STYLE } from './clean-atlas.js';
export { FANTASY_PARCHMENT_STYLE } from './fantasy-parchment.js';
export { HYPSOMETRIC_RELIEF_STYLE } from './hypsometric-relief.js';
export { BIOMES_CLIMATE_STYLE } from './biomes-climate.js';

export const BUILT_IN_STYLES: readonly MapStyleSpec[] = [
  CLEAN_ATLAS_STYLE,
  FANTASY_PARCHMENT_STYLE,
  HYPSOMETRIC_RELIEF_STYLE,
  BIOMES_CLIMATE_STYLE,
] as const;
