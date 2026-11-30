import type { SeedLanguagesCultures } from './cultures.js';
import type { SeedLanguagesRetainWithAncestors } from './retain-with-ancestors.js';
import type { SeedLanguagesArgs } from './seed-languages-args.js';
import type { Culture } from '@fantasy-maps/core';

/** Part of `seedLanguages`: Set-up. */
export function seedLanguagesStep3(
  args: SeedLanguagesArgs, culturesPart: SeedLanguagesCultures, retainWithAncestorsPart: SeedLanguagesRetainWithAncestors,
) {
  const { state } = args;
  const { cultures } = culturesPart;
  const { cultureAdj, cultureById, langById, languages } = retainWithAncestorsPart;
  for (const c of cultures) {
    if (c.pinned) continue;
    if (c.expansionism >= 1.0) continue;
    const nbs = cultureAdj.get(c.id);
    if (!nbs || nbs.size === 0) continue;
    let bestMajor: Culture | null = null;
    for (const nbId of nbs) {
      const nb = cultureById.get(nbId);
      if (!nb || nb.primaryLanguageId === c.primaryLanguageId) continue;
      if (nb.expansionism < 1.0) continue;
      const nbLang = langById.get(nb.primaryLanguageId);
      if (!nbLang || nbLang.status !== 'living') continue;
      if (!bestMajor || nb.expansionism > bestMajor.expansionism || (nb.expansionism === bestMajor.expansionism && nb.id < bestMajor.id)) {
        bestMajor = nb;
      }
    }
    if (bestMajor) {
      c.secondaryLanguageIds = [bestMajor.primaryLanguageId];
    } else {
      delete c.secondaryLanguageIds;
    }
  }
  state.languages = languages;
}

export type SeedLanguagesStep3 = ReturnType<typeof seedLanguagesStep3>;
