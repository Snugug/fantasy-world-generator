// `generateClimateAndHydrology`.
import { generateClimate } from '../climate.js';
import { generateHydrology } from './generate-hydrology.js';
import type { WorldState } from '@fantasy-maps/core';

export function generateClimateAndHydrology(state: WorldState): void {
  generateClimate(state);
  generateHydrology(state);
}
