// `generateHydrology`.
import { hydrologyCellRunoff } from './cell-runoff.js';
import type { GenerateHydrologyArgs } from './generate-hydrology-args.js';
import { hydrologyMajorBasins } from './major-basins.js';
import { hydrologyStep3 } from './step3.js';
import { hydrologyStep4 } from './step4.js';
import type { WorldState } from '@fantasy-maps/core';

export function generateHydrology(state: WorldState): void {
  const args: GenerateHydrologyArgs = { state };
  const majorBasinsPart = hydrologyMajorBasins(args);
  const cellRunoffPart = hydrologyCellRunoff(args, majorBasinsPart);
  const step3Part = hydrologyStep3(args, majorBasinsPart, cellRunoffPart);
  const step4Part = hydrologyStep4(args, majorBasinsPart, cellRunoffPart);
}
