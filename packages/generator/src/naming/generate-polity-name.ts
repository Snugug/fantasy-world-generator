// `generateMarkovWord`, `generateBurgName`, `pickWeightedRule`, `applyStateSuffix`, `toRoman`, `generatePolityName` and what goes with them.
import { buildMarkovModel, DEFAULT_REGIME_TITLES, TRAILING_VOWELS_RE, VOWEL_START_RE } from './build-markov-model.js';
import { capitalizeWord, isValidGeneratedWord, runMarkovWalk, synthesizeFallbackWord } from './run-markov-walk.js';
import type { Biome, Namebase, PolityRegime, Prng, StateSuffixRule } from '@fantasy-maps/core';

/**
 * Generates a deterministic order-2 Markov word (with order-1 backoff) honoring `minLength`,
 * `maxLength`, `repeatableLetters`, pronounceability guards, and optional `usedNames` deduplication.
 */
export function generateMarkovWord(
  base: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  const minLen = Math.max(1, Math.min(base.minLength, base.maxLength));
  const maxLen = Math.max(minLen, base.maxLength);
  const repeatable = new Set(base.repeatableLetters.toLowerCase());
  const model = buildMarkovModel(base.words);

  const maxAttempts = usedNames ? 48 : 28;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const word = runMarkovWalk(model, minLen, maxLen, repeatable, rng, attempt);
    if (!word) continue;
    if (usedNames && usedNames.has(word)) continue;
    usedNames?.add(word);
    return word;
  }

  for (let fb = 0; fb < 32; fb++) {
    const word = synthesizeFallbackWord(model, minLen, maxLen, repeatable, rng, fb);
    if (isValidGeneratedWord(word.toLowerCase(), minLen, maxLen, repeatable)) {
      if (!usedNames || !usedNames.has(word)) {
        usedNames?.add(word);
        return word;
      }
    }
  }

  // Guaranteed unique fallback within length bounds if usedNames exhausted normal combinations
  const baseWord = synthesizeFallbackWord(model, minLen, maxLen, repeatable, rng, 99);
  if (!usedNames || !usedNames.has(baseWord)) {
    usedNames?.add(baseWord);
    return baseWord;
  }

  const alphabet = [...model.consonants, ...model.vowels];
  const lower = baseWord.toLowerCase().split('');
  for (let pos = lower.length - 1; pos >= 1; pos--) {
    for (const ch of alphabet) {
      const trial = [...lower];
      trial[pos] = ch;
      const joined = trial.join('');
      if (isValidGeneratedWord(joined, minLen, maxLen, repeatable)) {
        const cap = capitalizeWord(joined);
        if (!usedNames.has(cap)) {
          usedNames.add(cap);
          return cap;
        }
      }
    }
  }

  usedNames.add(baseWord);
  return baseWord;
}

/**
 * Generates a settlement/burg name from `base` via {@link generateMarkovWord}.
 */
export function generateBurgName(
  base: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  return generateMarkovWord(base, rng, usedNames);
}

export function pickWeightedRule(rules: readonly StateSuffixRule[], rng: Prng): StateSuffixRule {
  let total = 0;
  for (const r of rules) {
    total += Math.max(0, r.weight ?? 1);
  }
  if (total <= 0) return rng.pick(rules);
  let roll = rng.next() * total;
  for (const r of rules) {
    roll -= Math.max(0, r.weight ?? 1);
    if (roll <= 0) return r;
  }
  return rules[rules.length - 1]!;
}

export function applyStateSuffix(stem: string, rawSuffix: string): string {
  const suffix = rawSuffix.replace(/^-+/, '').trim().toLowerCase();
  const baseStem = stem.trim();
  if (!baseStem) return capitalizeWord(suffix || 'ia');
  if (!suffix) return capitalizeWord(baseStem);

  const lowerStem = baseStem.toLowerCase();
  if (lowerStem.endsWith(suffix) && lowerStem.length > suffix.length + 2) {
    return capitalizeWord(baseStem);
  }

  let root = baseStem;
  if (VOWEL_START_RE.test(suffix)) {
    const stripped = baseStem.replace(TRAILING_VOWELS_RE, '');
    const lastSegAfterHyphen = stripped.split('-').pop() ?? '';
    if (stripped.length >= 2 && (!baseStem.includes('-') || lastSegAfterHyphen.length >= 1)) {
      root = stripped;
    }
  } else if (root.slice(-1).toLowerCase() === suffix[0]) {
    if (root.length >= 3) {
      root = root.slice(0, -1);
    }
  }

  return capitalizeWord(root + suffix);
}

export function toRoman(n: number): string {
  const numerals: readonly [number, string][] = [
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = Math.max(1, Math.floor(n));
  let out = '';
  for (const [val, sym] of numerals) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return out;
}

/**
 * Generates a culturally matched polity name and formal diplomatic `fullTitle` from `base`,
 * `regime`, and `capitalName`.
 */
export function generatePolityName(
  base: Namebase,
  regime: PolityRegime,
  capitalName: string,
  rng: Prng,
  options?: { isCityState?: boolean; usedNames?: Set<string> },
): { name: string; fullTitle: string } {
  const usedNames = options?.usedNames;
  const cap =
    capitalName.trim().length > 0
      ? capitalizeWord(capitalName.trim())
      : generateMarkovWord(base, rng);

  if (options?.isCityState) {
    const baseTitle = `Free City of ${cap}`;
    let candidate = baseTitle;
    if (usedNames && usedNames.has(candidate)) {
      for (let i = 2; i <= 25; i++) {
        const alt = `${baseTitle} ${toRoman(i)}`;
        if (!usedNames.has(alt)) {
          candidate = alt;
          break;
        }
      }
    }
    usedNames?.add(candidate);
    return { name: candidate, fullTitle: candidate };
  }

  const regimeRules = base.stateSuffixRules.filter(
    (r) => r.regimes && r.regimes.length > 0 && r.regimes.includes(regime),
  );
  const unconditionalRules = base.stateSuffixRules.filter(
    (r) => !r.regimes || r.regimes.length === 0,
  );
  const primaryPool: readonly StateSuffixRule[] =
    regimeRules.length > 0
      ? regimeRules
      : unconditionalRules.length > 0
        ? unconditionalRules
        : [{ suffix: 'ia', weight: 1 }];

  const selectedRule = pickWeightedRule(primaryPool, rng);
  let polityName = applyStateSuffix(cap, selectedRule.suffix);

  if (usedNames && usedNames.has(polityName)) {
    let resolved = false;
    const fallbackRules = [...primaryPool, ...unconditionalRules, { suffix: 'ia', weight: 1 }];
    for (const rule of fallbackRules) {
      const candidate = applyStateSuffix(cap, rule.suffix);
      if (!usedNames.has(candidate)) {
        polityName = candidate;
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const stem = generateMarkovWord(base, rng);
        const rule = pickWeightedRule(primaryPool, rng);
        const candidate = applyStateSuffix(stem, rule.suffix);
        if (!usedNames.has(candidate)) {
          polityName = candidate;
          resolved = true;
          break;
        }
      }
    }
    if (!resolved) {
      for (let i = 2; i <= 25; i++) {
        const candidate = `${polityName} ${toRoman(i)}`;
        if (!usedNames.has(candidate)) {
          polityName = candidate;
          break;
        }
      }
    }
  }

  usedNames?.add(polityName);

  const customTitles = base.regimeTitles[regime];
  const titles =
    customTitles && customTitles.length > 0 ? customTitles : DEFAULT_REGIME_TITLES[regime];
  const title = rng.pick(titles);
  const fullTitle = title.includes('{name}')
    ? title.replace(/\{name\}/g, polityName)
    : `${title} of ${polityName}`;

  return { name: polityName, fullTitle };
}

/**
 * Generates a culturally matched river name from `base` with optional `usedNames` deduplication.
 */
export function generateRiverName(
  base: Namebase,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const stem = generateMarkovWord(base, rng);
    const riverName = `${stem} River`;
    if (!usedNames || !usedNames.has(riverName)) {
      usedNames?.add(riverName);
      return riverName;
    }
  }

  const fallbackStem = generateMarkovWord(base, rng);
  for (let i = 2; i <= 50; i++) {
    const candidate = `${fallbackStem} River ${toRoman(i)}`;
    if (!usedNames || !usedNames.has(candidate)) {
      usedNames?.add(candidate);
      return candidate;
    }
  }

  const finalName = `${fallbackStem} River`;
  usedNames?.add(finalName);
  return finalName;
}

export interface ReligionNamingContext {
  biome?: Biome;
  hasHarbor?: boolean;
  hasRiver?: boolean;
  isHighland?: boolean;
  hearthName?: string;
  parentName?: string;
  secondaryParentName?: string;
}
