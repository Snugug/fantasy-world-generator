import type { SeedLanguagesArgs } from './seed-languages-args.js';

/** Part of `seedLanguages`: `cultures`. */
export function seedLanguagesCultures(args: SeedLanguagesArgs) {
  const { state } = args;
  const { cultures } = state;
  return { cultures };
}

export type SeedLanguagesCultures = ReturnType<typeof seedLanguagesCultures>;
