// `seedLanguages`.
import { seedLanguagesCultures } from './cultures.js';
import { seedLanguagesRetainWithAncestors } from './retain-with-ancestors.js';
import type { SeedLanguagesArgs } from './seed-languages-args.js';
import { seedLanguagesStep3 } from './step3.js';
import type { WorldState } from '@fantasy-maps/core';

/**
 * Phase A (Stage 4): Seeds first-class `Language` trees (living languages, regional/cultural
 * dialects, and classical liturgical parent tongues) right after `generateCultures` and links
 * every `Culture.primaryLanguageId` (plus optional border-contact `secondaryLanguageIds`).
 */
export function seedLanguages(state: WorldState): void {
  const args: SeedLanguagesArgs = { state };
  const culturesPart = seedLanguagesCultures(args);
  const { cultures } = culturesPart;
  if (cultures.length === 0) {
    state.languages = state.languages.filter((l) => l.pinned);
    return;
  }
  const retainWithAncestorsPart = seedLanguagesRetainWithAncestors(args, culturesPart);
  const step3Part = seedLanguagesStep3(args, culturesPart, retainWithAncestorsPart);
}
