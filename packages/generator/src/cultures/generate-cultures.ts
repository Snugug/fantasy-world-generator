// `generateCultures`.
import { culturesAllocCultureId } from './alloc-culture-id.js';
import { culturesCultureById } from './culture-by-id.js';
import { culturesFinalSubsumed } from './final-subsumed.js';
import type { GenerateCulturesArgs } from './generate-cultures-args.js';
import { culturesPinnedCultures } from './pinned-cultures.js';
import { culturesSlotCounts } from './slot-counts.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Phase A (Stage 4): Generates macro Architectural Spheres, Epoch 0 extinct precursors with
 * Ward-Perkins survival gradients, Epoch 1 living cultures / conquest waves / refugia / subsumption,
 * living-first 16-slot palette colors, `seedLanguages`, and Markov in-world ethnonyms.
 */
export function generateCultures(state: WorldState): void {
  const args: GenerateCulturesArgs = { state };
  const pinnedCulturesPart = culturesPinnedCultures(args);
  const { dryLandCount, pinnedCultures } = pinnedCulturesPart;
  if (dryLandCount.now === 0) {
    state.architecturalSpheres = [];
    state.cultures = pinnedCultures;
    return;
  }
  const allocCultureIdPart = culturesAllocCultureId(args, pinnedCulturesPart);
  const cultureByIdPart = culturesCultureById(args, pinnedCulturesPart, allocCultureIdPart);
  const finalSubsumedPart = culturesFinalSubsumed(args, pinnedCulturesPart, allocCultureIdPart, cultureByIdPart);
  const slotCountsPart = culturesSlotCounts(args, pinnedCulturesPart, finalSubsumedPart);
}
