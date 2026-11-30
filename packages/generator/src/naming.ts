import type {
  Biome,
  CultureType,
  Deity,
  LanguageKind,
  LanguageStatus,
  Namebase,
  PolityRegime,
  Prng,
  ReligionExclusivity,
  ReligionForm,
  ReligionOriginKind,
  ReligionOutreach,
  StateSuffixRule,
  VolcanoKind,
} from '@fantasy-maps/core';

const VOWEL_RE = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]/i;
const VOWEL_START_RE = /^[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]/i;
const TRAILING_VOWELS_RE = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]+$/i;
const NON_WORD_CHAR_RE = /[^\p{L}-]/gu;

const FALLBACK_WORDS = ['ala', 'bel', 'cor', 'dar', 'eln'] as const;
const FALLBACK_VOWELS = ['a', 'e', 'i', 'o', 'u'] as const;
const FALLBACK_CONSONANTS = ['k', 'l', 'm', 'n', 'r', 's', 't'] as const;

const DEFAULT_REGIME_TITLES: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Kingdom', 'Principality', 'Grand Duchy', 'Empire'],
  republic: ['Republic', 'Commonwealth', 'Free Republic'],
  oligarchy: ['Oligarchy', 'Merchant League', 'Council State'],
  theocracy: ['Theocracy', 'Holy See', 'Sacred Mandate'],
  magocracy: ['Magocracy', 'Arcane Conclave', 'Sorcerous Dominion'],
  stratocracy: ['Stratocracy', 'Marshalcy', 'Iron Directorate'],
  confederation: ['Confederation', 'League', 'Federation'],
};

const MONOTHEISM_EPITHETS = [
  'The Eternal One',
  'Maker of All',
  'The Undivided Light',
  'Sovereign of Heaven & Earth',
  'The All-Seeing',
  'First & Last',
] as const;

const PANTHEISM_EPITHETS = [
  'The World-Soul',
  'Spirit of All Things',
  'The Living Cosmos',
  'Breath of Nature',
  'The Boundless Whole',
] as const;

const DUALISM_PAIRS: readonly [
  { sphere: string; epithet: string },
  { sphere: string; epithet: string },
][] = [
  [
    { sphere: 'Light & Order', epithet: 'Lord of the Dawn' },
    { sphere: 'Dark & Chaos', epithet: 'Keeper of the Abyss' },
  ],
  [
    { sphere: 'Sky & Truth', epithet: 'The Radiant Arbiter' },
    { sphere: 'Earth & Mystery', epithet: 'The Hidden Weaver' },
  ],
  [
    { sphere: 'Creation & Flame', epithet: 'The Flame-Bringer' },
    { sphere: 'Decay & Ash', epithet: 'The Ash-Reaper' },
  ],
  [
    { sphere: 'Solar Law', epithet: 'Warden of Day' },
    { sphere: 'Lunar Tide', epithet: 'Warden of Night' },
  ],
];

const SUPREME_POLYTHEISM_EPITHETS = [
  'Sovereign of the Firmament',
  'Crown of the Heavens',
  'First Among the Gods',
  'High Arbiter of Fate',
  'Warden of the High Throne',
] as const;

const SUPREME_POLYTHEISM_SPHERES = [
  'Sky, Sovereignty & Fate',
  'Heavens & Cosmic Order',
  'Crown, Thunder & Destiny',
] as const;

export const PANTHEON_SPHERES = [
  'Seas & Storms',
  'Harvest & Hearth',
  'Forge & Earth',
  'Sun & Law',
  'Hunt & Wilds',
  'Moon & Memory',
  'Trade & Roads',
  'Lore & Stars',
] as const;

interface SphereTemplate {
  readonly names: readonly string[];
  readonly epithets: readonly string[];
}

const LESSER_DEITY_TEMPLATES: Readonly<Record<string, SphereTemplate>> = {
  'Seas & Storms': {
    names: ['The Salt Sovereign', 'The Gale-Strider', 'The Deep Mother', 'The Tempest Stag'],
    epithets: ['Lord of Tempest & Tide', 'Watcher of the Shoals', 'Mistress of the Monsoon'],
  },
  'Harvest & Hearth': {
    names: ['The Golden Sheaf', 'The Hearth-Keeper', 'The Green Mother', 'The Amber Sickle'],
    epithets: ['Lady of Grain & Ember', 'Patron of Granaries', 'Keeper of the Warm Fire'],
  },
  'Forge & Earth': {
    names: ['The Iron Anvil', 'The Deep Smith', 'The Stone Shaper', 'The Copper Hammer'],
    epithets: ['Master of Ore & Kiln', 'Warden of the Mountain Roots', 'Patron of Masons'],
  },
  'Sun & Law': {
    names: ['The Radiant Scales', 'The Dawn Arbiter', 'The Brazen Spear', 'The Sun-Judge'],
    epithets: ['Herald of Noon & Oaths', 'Keeper of Just Measure', 'Light of the High Court'],
  },
  'Hunt & Wilds': {
    names: ['The Silver Stag', 'The Thorn Hound', 'The Arrow-Swift', 'The Forest Stalker'],
    epithets: ['Tracker of the Deep Woods', 'Lady of the Bough & Bow', 'Warden of Untamed Beasts'],
  },
  'Moon & Memory': {
    names: ['The Pale Crescent', 'The Night Weaver', 'The Silver Lantern', 'The Dreaming Owl'],
    epithets: ['Keeper of Forgotten Names', 'Watcher of Sleep & Tides', 'Mistress of Quiet Hours'],
  },
  'Trade & Roads': {
    names: ['The Brass Compass', 'The Wayfarer', 'The Coin-Bearer', 'The Crossroads Fox'],
    epithets: ['Patron of Caravans & Ports', 'Warden of Milestones', 'Keeper of Fair Bargains'],
  },
  'Lore & Stars': {
    names: ['The Starlit Owl', 'The Astrolabe', 'The Chronicler', 'The Ink-Feather'],
    epithets: ['Weaver of Constellations', 'Keeper of Scrolls & Signs', 'Guide of Scholars'],
  },
};

interface MarkovModel {
  readonly wordCount: number;
  readonly order2: ReadonlyMap<string, readonly string[]>;
  readonly order1: ReadonlyMap<string, readonly string[]>;
  readonly starts: readonly string[];
  readonly vowels: readonly string[];
  readonly consonants: readonly string[];
  readonly stems: readonly string[];
}

const MAX_MODEL_CACHE = 256;
const MODEL_CACHE = new Map<string, MarkovModel>();

function isVowel(ch: string): boolean {
  return VOWEL_RE.test(ch);
}

function containsVowel(str: string): boolean {
  return VOWEL_RE.test(str);
}

function normalizeCorpusWords(words: readonly string[]): string[] {
  const cleaned: string[] = [];
  for (const raw of words) {
    const clean = raw
      .trim()
      .toLowerCase()
      .replace(NON_WORD_CHAR_RE, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '');
    if (clean.length > 0) {
      cleaned.push(clean);
    }
  }
  return cleaned.length > 0 ? cleaned : [...FALLBACK_WORDS];
}

function pushTransition(map: Map<string, string[]>, key: string, value: string): void {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(value);
}

function buildMarkovModel(rawWords: readonly string[]): MarkovModel {
  const words = normalizeCorpusWords(rawWords);
  const cacheKey = words.join('\u0001');
  const cached = MODEL_CACHE.get(cacheKey);
  if (cached) return cached;

  const order2 = new Map<string, string[]>();
  const order1 = new Map<string, string[]>();
  const starts: string[] = [];
  const vowelSet = new Set<string>();
  const consonantSet = new Set<string>();

  for (const w of words) {
    starts.push(w[0]!);
    const padded = `^^${w}$`;
    for (let i = 2; i < padded.length; i++) {
      const c2 = padded[i - 2]!;
      const c1 = padded[i - 1]!;
      const next = padded[i]!;
      pushTransition(order2, c2 + c1, next);
      pushTransition(order1, c1, next);
      if (next !== '$' && next !== '-') {
        if (isVowel(next)) vowelSet.add(next);
        else consonantSet.add(next);
      }
    }
  }

  const model: MarkovModel = {
    wordCount: words.length,
    order2,
    order1,
    starts,
    vowels: vowelSet.size > 0 ? Array.from(vowelSet) : [...FALLBACK_VOWELS],
    consonants: consonantSet.size > 0 ? Array.from(consonantSet) : [...FALLBACK_CONSONANTS],
    stems: words,
  };

  if (MODEL_CACHE.size >= MAX_MODEL_CACHE) {
    const oldestKey = MODEL_CACHE.keys().next().value;
    if (oldestKey !== undefined) MODEL_CACHE.delete(oldestKey);
  }
  MODEL_CACHE.set(cacheKey, model);
  return model;
}

function trailingRunLength(chars: readonly string[], matchVowel: boolean): number {
  let run = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    if (ch === '-' || ch === ' ') break;
    if (isVowel(ch) === matchVowel) run++;
    else break;
  }
  return run;
}

function hyphenCount(chars: readonly string[]): number {
  let count = 0;
  for (const ch of chars) {
    if (ch === '-') count++;
  }
  return count;
}

function lastSegmentLength(chars: readonly string[]): number {
  let len = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] === '-') break;
    len++;
  }
  return len;
}

function lastSegmentHasVowel(chars: readonly string[]): boolean {
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    if (ch === '-') break;
    if (isVowel(ch)) return true;
  }
  return false;
}

function isNextCharAllowed(
  chars: readonly string[],
  next: string,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  maxConsonantRun: number,
): boolean {
  const len = chars.length;

  if (next === '$') {
    if (len < minLen) return false;
    if (len === 0 || chars[len - 1] === '-') return false;
    if (!lastSegmentHasVowel(chars)) return false;
    if (hyphenCount(chars) > 0 && lastSegmentLength(chars) < 2) return false;
    if (!containsVowel(chars.join(''))) return false;
    return true;
  }

  if (len >= maxLen) return false;

  if (next === '-') {
    if (len < 2 || len > maxLen - 3) return false;
    if (chars[len - 1] === '-') return false;
    if (hyphenCount(chars) >= 1) return false;
    if (!lastSegmentHasVowel(chars)) return false;
    return true;
  }

  const prev1 = len >= 1 ? chars[len - 1]! : '';
  const prev2 = len >= 2 ? chars[len - 2]! : '';
  if (next === prev1) {
    if (!repeatable.has(next)) return false;
    if (next === prev2) return false;
  }

  const nextIsVowel = isVowel(next);
  if (nextIsVowel) {
    if (trailingRunLength(chars, true) >= 3) return false;
  } else {
    const consRun = trailingRunLength(chars, false);
    if (consRun >= maxConsonantRun) return false;
  }

  return true;
}

function hasDisallowedRepeats(word: string, repeatable: ReadonlySet<string>): boolean {
  const lower = word.toLowerCase();
  let run = 1;
  for (let i = 1; i < lower.length; i++) {
    const ch = lower[i]!;
    if (ch === lower[i - 1]) {
      run++;
      if (run > 2 || !repeatable.has(ch) || ch === '-') {
        return true;
      }
    } else {
      run = 1;
    }
  }
  return false;
}

function isValidGeneratedWord(
  raw: string,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
): boolean {
  if (raw.length < minLen || raw.length > maxLen) return false;
  if (raw.startsWith('-') || raw.endsWith('-') || raw.includes('--')) return false;
  if (hasDisallowedRepeats(raw, repeatable)) return false;
  if (!containsVowel(raw)) return false;

  const segments = raw.split('-');
  for (const seg of segments) {
    if (seg.length < 2 || !containsVowel(seg)) return false;
  }
  return true;
}

function capitalizeWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/(^|[-\s])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}

function stripDisallowedRepeats(
  chars: readonly string[],
  repeatable: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const ch of chars) {
    if (ch === '-' && (out.length === 0 || out[out.length - 1] === '-')) continue;
    const len = out.length;
    if (len >= 1 && out[len - 1] === ch) {
      if (!repeatable.has(ch) || ch === '-') continue;
      if (len >= 2 && out[len - 2] === ch) continue;
    }
    out.push(ch);
  }
  return out;
}

function synthesizeFallbackWord(
  model: MarkovModel,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  rng: Prng,
  attemptOffset: number,
): string {
  const chars: string[] = [];
  const s1 = model.stems[(attemptOffset + rng.int(0, model.stems.length - 1)) % model.stems.length]!;
  const s2 = model.stems[(attemptOffset * 3 + rng.int(0, model.stems.length - 1)) % model.stems.length]!;

  const p1 = s1.replace(/-/g, '').slice(0, Math.max(2, Math.ceil(s1.length * 0.6)));
  const p2 = s2.replace(/-/g, '').slice(Math.floor(s2.length * 0.35));

  for (const ch of p1) chars.push(ch);
  if (chars.length > 0 && p2.length > 0 && !isVowel(chars[chars.length - 1]!) && !isVowel(p2[0]!)) {
    chars.push(rng.pick(model.vowels));
  }
  for (const ch of p2) {
    if (chars.length >= maxLen) break;
    chars.push(ch);
  }

  let cleaned = stripDisallowedRepeats(chars, repeatable);

  while (cleaned.length < minLen) {
    const needVowel = cleaned.length === 0 || !isVowel(cleaned[cleaned.length - 1]!);
    const pool = needVowel ? model.vowels : model.consonants;
    const candidates = pool.filter((ch) =>
      isNextCharAllowed(cleaned, ch, minLen, maxLen, repeatable, 3),
    );
    const picked = candidates.length > 0 ? rng.pick(candidates) : rng.pick(model.vowels);
    if (
      cleaned.length >= 1 &&
      picked === cleaned[cleaned.length - 1] &&
      !repeatable.has(picked)
    ) {
      const alt = model.vowels.find((v) => v !== picked) ?? 'a';
      cleaned.push(alt);
    } else {
      cleaned.push(picked);
    }
    cleaned = stripDisallowedRepeats(cleaned, repeatable);
  }

  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === '-') {
    cleaned.pop();
  }
  if (!containsVowel(cleaned.join('')) && cleaned.length > 0) {
    cleaned[cleaned.length - 1] = rng.pick(model.vowels);
  }

  return capitalizeWord(cleaned.join(''));
}

function runMarkovWalk(
  model: MarkovModel,
  minLen: number,
  maxLen: number,
  repeatable: ReadonlySet<string>,
  rng: Prng,
  attempt: number,
): string | null {
  const chars: string[] = [];
  const smallCorpus = model.wordCount < 15;
  const maxConsonantRun = 3;

  for (let step = 0; step < maxLen + 4; step++) {
    const prev2 = chars.length >= 2 ? chars[chars.length - 2]! : '^';
    const prev1 = chars.length >= 1 ? chars[chars.length - 1]! : '^';

    const raw2 = model.order2.get(prev2 + prev1) ?? [];
    const raw1 = model.order1.get(prev1) ?? [];

    const allowEarlyExit = !(smallCorpus && attempt >= 2 && chars.length < maxLen - 2);

    const filterFn = (ch: string): boolean => {
      if (ch === '$' && !allowEarlyExit && (raw1.some((x) => x !== '$') || raw2.some((x) => x !== '$'))) {
        return false;
      }
      return isNextCharAllowed(chars, ch, minLen, maxLen, repeatable, maxConsonantRun);
    };

    const valid2 = raw2.filter(filterFn);
    const valid1 = raw1.filter(filterFn);

    let chosen: string | undefined;
    const preferBackoff =
      smallCorpus &&
      attempt > 0 &&
      valid1.length > 1 &&
      (valid2.length <= 1 || rng.next() < 0.35);

    if (!preferBackoff && valid2.length > 0) {
      chosen = rng.pick(valid2);
    } else if (valid1.length > 0) {
      chosen = rng.pick(valid1);
    } else if (chars.length >= minLen && isNextCharAllowed(chars, '$', minLen, maxLen, repeatable, maxConsonantRun)) {
      chosen = '$';
    } else {
      // Bridge dead-end short stems cleanly using corpus start/vowel/consonant distribution
      const needVowel = chars.length > 0 && trailingRunLength(chars, false) >= 2;
      const bridgePool = needVowel
        ? model.vowels
        : chars.length === 0
          ? model.starts
          : [...model.starts, ...model.vowels, ...model.consonants];
      const validBridge = bridgePool.filter((ch) =>
        isNextCharAllowed(chars, ch, minLen, maxLen, repeatable, maxConsonantRun),
      );
      if (validBridge.length > 0) {
        chosen = rng.pick(validBridge);
      } else {
        return null;
      }
    }

    if (chosen === '$') break;
    chars.push(chosen);
    if (chars.length >= maxLen) break;
  }

  const candidate = chars.join('');
  if (!isValidGeneratedWord(candidate, minLen, maxLen, repeatable)) {
    return null;
  }
  return capitalizeWord(candidate);
}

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

function pickWeightedRule(rules: readonly StateSuffixRule[], rng: Prng): StateSuffixRule {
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

function applyStateSuffix(stem: string, rawSuffix: string): string {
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

function toRoman(n: number): string {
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

/**
 * Generates a culturally matched volcano name from `base` and `kind` with optional `usedNames` deduplication.
 */
export function generateVolcanoName(
  base: Namebase,
  kind: VolcanoKind,
  rng: Prng,
  usedNames?: Set<string>,
): string {
  for (let attempt = 0; attempt < 32; attempt++) {
    const stem = generateMarkovWord(base, rng);
    let label: string;
    if (kind === 'caldera') {
      const r = rng.next();
      label = r < 0.62 ? `${stem} Caldera` : r < 0.88 ? `${stem} Crater` : `Mount ${stem}`;
    } else if (kind === 'rift-fissure') {
      const r = rng.next();
      label = r < 0.55 ? `${stem} Fissure` : r < 0.85 ? `${stem} Rift` : `${stem} Vent`;
    } else if (kind === 'shield') {
      const r = rng.next();
      label = r < 0.65 ? `Mount ${stem}` : r < 0.88 ? `${stem} Dome` : `${stem} Shield`;
    } else {
      const r = rng.next();
      label = r < 0.68 ? `Mount ${stem}` : r < 0.9 ? `${stem} Peak` : `${stem} Cone`;
    }
    if (!usedNames || !usedNames.has(label)) {
      usedNames?.add(label);
      return label;
    }
  }

  const fallbackStem = generateMarkovWord(base, rng);
  const suffix =
    kind === 'caldera'
      ? 'Caldera'
      : kind === 'rift-fissure'
        ? 'Fissure'
        : kind === 'shield'
          ? 'Dome'
          : 'Peak';
  const useMountPrefix = (kind === 'stratovolcano' || kind === 'shield') && rng.next() < 0.5;
  for (let i = 2; i <= 50; i++) {
    const candidate = useMountPrefix
      ? `Mount ${fallbackStem} ${toRoman(i)}`
      : `${fallbackStem} ${suffix} ${toRoman(i)}`;
    if (!usedNames || !usedNames.has(candidate)) {
      usedNames?.add(candidate);
      return candidate;
    }
  }

  const finalName = useMountPrefix ? `Mount ${fallbackStem}` : `${fallbackStem} ${suffix}`;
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

const ANIMISM_SPIRIT_SPHERES: readonly {
  sphere: string;
  epithets: readonly string[];
  niche: 'riparian' | 'highland' | 'forest' | 'maritime' | 'arid' | 'tundra' | 'steppe' | 'universal';
}[] = [
  { sphere: 'Rivers & Springs', epithets: ['Voice of the Current', 'Keeper of the Confluence', 'Watcher of the Ford'], niche: 'riparian' },
  { sphere: 'Peaks & Stone', epithets: ['Old Father of Crags', 'Warden of the Ridge', 'Breath of the Summit'], niche: 'highland' },
  { sphere: 'Groves & Roots', epithets: ['Heart of the Canopy', 'Keeper of the Deep Woods', 'Mother of Sap'], niche: 'forest' },
  { sphere: 'Tides & Shoals', epithets: ['Mistress of the Reef', 'Whisper of the Undertow', 'Keeper of the Salt-Mist'], niche: 'maritime' },
  { sphere: 'Oases & Dunes', epithets: ['Keeper of the Wellspring', 'Walker of the Salt-Flats', 'Voice of the Mirage'], niche: 'arid' },
  { sphere: 'Frost & Aurora', epithets: ['Keeper of the Hearth-Flame', 'Watcher of the Thaw', 'Shepherd of the White Wastes'], niche: 'tundra' },
  { sphere: 'Sky & Thunder', epithets: ['Lord of the Open Sky', 'Rider of the Storm', 'Voice of the Tallgrass'], niche: 'steppe' },
  { sphere: 'Winds & Sky', epithets: ['Rider of the Monsoon', 'Shepherd of Clouds', 'Voice of the Gale'], niche: 'universal' },
  { sphere: 'Hearth & Soil', epithets: ['Keeper of the Furrow', 'Spirit of the Warm Stone', 'Guardian of the Loam'], niche: 'universal' },
];

const VENERATION_ANCESTOR_SPHERES: readonly { sphere: string; epithets: readonly string[] }[] = [
  { sphere: 'First Founders', epithets: ['First of the Hearth', 'Founder of the Line', 'Bearer of the Old Oath'] },
  { sphere: 'Law & Memory', epithets: ['Keeper of the Ledger', 'Voice of the Elders', 'Witness of Covenants'] },
  { sphere: 'Craft & Heritage', epithets: ['Master of the First Loom', 'Shaper of the Old Bronze', 'Guide of Apprentices'] },
  { sphere: 'Valor & Shield', epithets: ['Warden of the March', 'Shield of the Kin', 'Bearer of the Banner'] },
  { sphere: 'Voyage & Return', epithets: ['Guide of the Diaspora', 'Lantern of the Road Home', 'Navigator of the Forebears'] },
];

const PATRON_ARCHETYPES: readonly { epithet: string; sphere: string; coastal?: boolean; highland?: boolean }[] = [
  { epithet: 'The Slumbering Leviathan', sphere: 'Tides & Deep Oaths', coastal: true },
  { epithet: 'The Crowned Wyrm', sphere: 'Flame & Tribute', highland: true },
  { epithet: 'The Undying Sovereign', sphere: 'Throne & Eternal Law' },
  { epithet: 'The Bound Titan', sphere: 'Stone & Endurance', highland: true },
  { epithet: 'The Amber Colossus', sphere: 'Dominion & Fate' },
  { epithet: 'The Tide-Crowned Oracle', sphere: 'Seas & Prophecy', coastal: true },
  { epithet: 'The First Ascendant', sphere: 'Power & Pilgrimage' },
];

const DISCIPLINE_MASTER_EPITHETS = [
  'The First Awakened',
  'Keeper of the Quiet Axis',
  'Walker of the Seven Steps',
  'Founder of the Inner Lamp',
  'Master of the Still Meridian',
] as const;

const DISCIPLINE_SPHERES = [
  'Stillness & Ascent',
  'Breath & Discipline',
  'Insight & Balance',
  'The Unbroken Path',
  'Inner Flame & Clarity',
] as const;

const COMMUNION_ASPECTS: readonly { epithet: string; sphere: string }[] = [
  { epithet: 'The First Harmony', sphere: 'Shared Mind & Consensus' },
  { epithet: 'The Linking Thread', sphere: 'Echo & Bond' },
  { epithet: 'The Still Resonance', sphere: 'Memory & Concord' },
  { epithet: 'The Listening Weave', sphere: 'Unity & Vigilance' },
];

const MYSTERY_COVENANTS: readonly { epithet: string; sphere: string }[] = [
  { epithet: 'Keeper of the Seventh Debt', sphere: 'Secrets & Bargains' },
  { epithet: 'The Veiled Witness', sphere: 'Hidden Oaths & Night' },
  { epithet: 'Warden of the Closed Door', sphere: 'Riddles & Passage' },
  { epithet: 'The Salt-Ledger', sphere: 'Contracts & Shadows' },
  { epithet: 'The Pale Hour', sphere: 'Time & Forbidden Lore' },
];

/**
 * Generates a culturally grounded sacred-figure set for any of the 8 {@link ReligionForm} paradigms.
 */
export function generateDeitySet(
  base: Namebase,
  form: ReligionForm,
  rng: Prng,
  context: ReligionNamingContext = {},
): Deity[] {
  const usedDeityNames = new Set<string>();

  if (form === 'sovereign') {
    // 70% singular supreme deity; 30% opposing cosmic pair (dualism)
    if (rng.next() < 0.3) {
      const [first, second] = rng.pick(DUALISM_PAIRS);
      return [
        {
          id: 'deity-1',
          name: generateMarkovWord(base, rng, usedDeityNames),
          kind: 'deity',
          epithet: first.epithet,
          sphere: first.sphere,
          rank: 'supreme',
        },
        {
          id: 'deity-2',
          name: generateMarkovWord(base, rng, usedDeityNames),
          kind: 'deity',
          epithet: second.epithet,
          sphere: second.sphere,
          rank: 'supreme',
        },
      ];
    }
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'deity',
        epithet: rng.pick(MONOTHEISM_EPITHETS),
        sphere: 'Creation & Providence',
        rank: 'supreme',
      },
    ];
  }

  if (form === 'animism') {
    const b = context.biome;
    const isForest = Boolean(b && b.includes('forest'));
    const isArid = b === 'desert';
    const isTundra = b === 'tundra' || b === 'ice';
    const isSteppe = b === 'temperate-grassland' || b === 'savanna' || b === 'mediterranean-scrub';
    const isWet = Boolean(context.hasRiver || b === 'wetland');

    // Only allow spirit spheres that actually exist in the hearth's environment (no forest groves in desert/tundra!)
    const allowed = ANIMISM_SPIRIT_SPHERES.filter((entry) => {
      if (entry.niche === 'universal') return true;
      if (entry.niche === 'forest') return isForest;
      if (entry.niche === 'riparian') return isWet;
      if (entry.niche === 'maritime') return Boolean(context.hasHarbor);
      if (entry.niche === 'highland') return Boolean(context.isHighland || b === 'alpine');
      if (entry.niche === 'arid') return isArid;
      if (entry.niche === 'tundra') return isTundra;
      if (entry.niche === 'steppe') return isSteppe;
      return true;
    });
    const pool = [...(allowed.length > 0 ? allowed : ANIMISM_SPIRIT_SPHERES)];
    // Rank matched ecological niches above generic universal spheres
    pool.sort((a, bSpec) => {
      const score = (entry: (typeof ANIMISM_SPIRIT_SPHERES)[number]) => {
        if (entry.niche === 'universal') return 0;
        if (entry.niche === 'arid' && isArid) return isWet ? 2 : 4;
        if (entry.niche === 'tundra' && isTundra) return 4;
        if (entry.niche === 'forest' && isForest) return 3.5;
        if (entry.niche === 'riparian' && isWet) return 3.5;
        if (entry.niche === 'maritime' && context.hasHarbor) return 3;
        if (entry.niche === 'highland' && (context.isHighland || b === 'alpine')) return 3;
        if (entry.niche === 'steppe' && isSteppe) return 3;
        return 1;
      };
      return score(bSpec) - score(a);
    });
    const supremeSpec = pool[0]!;
    const out: Deity[] = [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'spirit',
        epithet: rng.pick(PANTHEISM_EPITHETS),
        sphere: supremeSpec.sphere,
        rank: 'supreme',
      },
    ];
    const lesserCount = Math.min(pool.length - 1, rng.int(2, 3));
    for (let i = 0; i < lesserCount; i++) {
      const spec = pool[(i + 1) % pool.length]!;
      out.push({
        id: `deity-${i + 2}`,
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'spirit',
        epithet: rng.pick(spec.epithets),
        sphere: spec.sphere,
        rank: 'lesser',
      });
    }
    return out;
  }

  if (form === 'veneration') {
    const out: Deity[] = [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'ancestor',
        epithet: rng.pick(VENERATION_ANCESTOR_SPHERES[0]!.epithets),
        sphere: VENERATION_ANCESTOR_SPHERES[0]!.sphere,
        rank: 'supreme',
      },
    ];
    const lesserCount = rng.int(2, 3);
    for (let i = 0; i < lesserCount; i++) {
      const spec = VENERATION_ANCESTOR_SPHERES[(i + 1) % VENERATION_ANCESTOR_SPHERES.length]!;
      out.push({
        id: `deity-${i + 2}`,
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'ancestor',
        epithet: rng.pick(spec.epithets),
        sphere: spec.sphere,
        rank: 'lesser',
      });
    }
    return out;
  }

  if (form === 'patron') {
    const preferred = PATRON_ARCHETYPES.filter(
      (a) =>
        (!a.coastal && !a.highland) ||
        (context.hasHarbor && a.coastal) ||
        (context.isHighland && a.highland),
    );
    const chosen = rng.pick(preferred.length > 0 ? preferred : PATRON_ARCHETYPES);
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'patron',
        epithet: chosen.epithet,
        sphere: chosen.sphere,
        rank: 'supreme',
      },
    ];
  }

  if (form === 'discipline') {
    const count = rng.int(1, 2);
    const out: Deity[] = [];
    for (let i = 0; i < count; i++) {
      out.push({
        id: `deity-${i + 1}`,
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'master',
        epithet: DISCIPLINE_MASTER_EPITHETS[(rng.int(0, DISCIPLINE_MASTER_EPITHETS.length - 1) + i) % DISCIPLINE_MASTER_EPITHETS.length]!,
        sphere: DISCIPLINE_SPHERES[(rng.int(0, DISCIPLINE_SPHERES.length - 1) + i) % DISCIPLINE_SPHERES.length]!,
        rank: i === 0 ? 'supreme' : 'lesser',
      });
    }
    return out;
  }

  if (form === 'communion') {
    const out: Deity[] = [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'chorus',
        epithet: COMMUNION_ASPECTS[0]!.epithet,
        sphere: COMMUNION_ASPECTS[0]!.sphere,
        rank: 'supreme',
      },
    ];
    for (let i = 1; i <= 2; i++) {
      const aspect = COMMUNION_ASPECTS[i]!;
      out.push({
        id: `deity-${i + 1}`,
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'chorus',
        epithet: aspect.epithet,
        sphere: aspect.sphere,
        rank: 'lesser',
      });
    }
    return out;
  }

  if (form === 'mystery') {
    const chosen = rng.pick(MYSTERY_COVENANTS);
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        kind: 'covenant',
        epithet: chosen.epithet,
        sphere: chosen.sphere,
        rank: 'supreme',
      },
    ];
  }

  // 'pantheon': 1 supreme deity named from `base` + 3..5 lesser deities with distinct spheres
  const deities: Deity[] = [
    {
      id: 'deity-1',
      name: generateMarkovWord(base, rng, usedDeityNames),
      kind: 'deity',
      epithet: rng.pick(SUPREME_POLYTHEISM_EPITHETS),
      sphere: rng.pick(SUPREME_POLYTHEISM_SPHERES),
      rank: 'supreme',
    },
  ];

  const lesserCount = rng.int(3, 5);
  const shuffledSpheres = [...PANTHEON_SPHERES];
  for (let i = shuffledSpheres.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = shuffledSpheres[i]!;
    shuffledSpheres[i] = shuffledSpheres[j]!;
    shuffledSpheres[j] = tmp;
  }

  for (let i = 0; i < lesserCount; i++) {
    const sphere = shuffledSpheres[i]!;
    const tpl = LESSER_DEITY_TEMPLATES[sphere]!;
    deities.push({
      id: `deity-${i + 2}`,
      name: rng.pick(tpl.names),
      kind: 'deity',
      epithet: rng.pick(tpl.epithets),
      sphere,
      rank: 'lesser',
    });
  }

  return deities;
}

/**
 * Generates a distinct, culturally grounded religion name reflecting paradigm and lineage.
 */
export function generateReligionName(
  base: Namebase,
  form: ReligionForm,
  originKind: ReligionOriginKind,
  deities: readonly Deity[],
  rng: Prng,
  context: ReligionNamingContext = {},
  usedNames?: Set<string>,
): string {
  const supreme = deities[0]?.name ?? generateMarkovWord(base, rng);
  const second = deities[1]?.name;
  const hearth = context.hearthName?.trim() || generateMarkovWord(base, rng);

  const buildCandidates = (stem: string): string[] => {
    if (originKind === 'schism') {
      const parentShort = context.parentName?.split(' ').slice(-1)[0] || supreme;
      return [
        `${hearth} Rite`,
        `Reformed ${parentShort}`,
        `Free Order of ${supreme}`,
        `New ${stem} Covenant`,
      ];
    }
    if (originKind === 'syncretic') {
      return [
        `${hearth} Concord`,
        `Harmonized Way of ${stem}`,
        `Twin-Rite of ${hearth}`,
        `United ${stem} Accord`,
      ];
    }
    switch (form) {
      case 'pantheon':
        return [`${supreme} Pantheon`, `Rites of ${stem}`, `The ${stem} Divines`, `Circle of ${supreme}`];
      case 'sovereign':
        return second
          ? [`Twin Scales of ${supreme} & ${second}`, `Order of ${supreme}`, `The ${stem} Creed`, `Faith of ${supreme}`]
          : [`Faith of ${supreme}`, `Order of ${supreme}`, `The ${stem} Orthodoxy`, `Crown of ${supreme}`];
      case 'animism':
        return [`Spirits of ${hearth}`, `${stem} Spirit-Lore`, `Keepers of ${stem}`, `The ${hearth} Whisper`];
      case 'veneration':
        return [`Ancestors of ${stem}`, `Lineage of ${supreme}`, `The ${stem} Forebears`, `Hearth of ${supreme}`];
      case 'patron':
        return [`Court of ${supreme}`, `Oath of ${supreme}`, `Dominion of ${supreme}`, `Sanctuary of ${supreme}`];
      case 'discipline':
        return [`Way of ${stem}`, `Path of ${supreme}`, `${stem} Discipline`, `Stillness of ${hearth}`];
      case 'communion':
        return [`Chorus of ${stem}`, `The ${stem} Concordance`, `Weave of ${supreme}`, `Unison of ${hearth}`];
      case 'mystery':
        return [`Covenant of ${supreme}`, `Veil of ${stem}`, `House of ${supreme}`, `The ${stem} Pact`];
    }
  };

  for (let attempt = 0; attempt < 12; attempt++) {
    const stem = generateMarkovWord(base, rng);
    const candidates = buildCandidates(stem);
    const start = rng.int(0, candidates.length - 1);
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[(start + i) % candidates.length]!;
      if (!usedNames || !usedNames.has(cand)) {
        usedNames?.add(cand);
        return cand;
      }
    }
  }

  const fallbackBase = buildCandidates(generateMarkovWord(base, rng))[0]!;
  for (let i = 2; i <= 50; i++) {
    const cand = `${fallbackBase} ${toRoman(i)}`;
    if (!usedNames || !usedNames.has(cand)) {
      usedNames?.add(cand);
      return cand;
    }
  }
  usedNames?.add(fallbackBase);
  return fallbackBase;
}

/**
 * Generates 2-3 behavioral tenets grounded in paradigm, exclusivity, outreach, and hearth ecology.
 */
export function generateReligionTenets(
  form: ReligionForm,
  exclusivity: ReligionExclusivity,
  outreach: ReligionOutreach,
  rng: Prng,
  context: ReligionNamingContext = {},
): string[] {
  const paradigmTenets: Readonly<Record<ReligionForm, readonly string[]>> = {
    pantheon: ['Seasonal Offerings', 'Craft-Patron Shrines', 'Civic Festivals'],
    sovereign: ['Sacred Canon', 'Unified Liturgy', 'Divine Mandate'],
    animism: ['Sacred Landmarks', 'Spirit Appeasement', 'Seasonal Taboos'],
    veneration: ['Ancestral Memorials', 'Lineage Oaths', 'Burial Reverence'],
    patron: ['Pilgrimage Mandate', 'Living Tribute', 'Direct Intercession'],
    discipline: ['Monastic Retreat', 'Contemplative Study', 'Ascetic Mastery'],
    communion: ['Shared Chorus', 'Consensus Rites', 'Unbroken Accord'],
    mystery: ['Oath-Bound Secrecy', 'Initiation Trials', 'Hidden Bargains'],
  };

  const exclusivityTenet: Readonly<Record<ReligionExclusivity, string>> = {
    exclusive: 'Strict Orthodoxy',
    pluralist: 'Civic Tolerance',
    syncretic: 'Syncretic Absorption',
  };

  const outreachTenet: Readonly<Record<ReligionOutreach, string>> = {
    missionary: 'Proselytizing Orders',
    communal: 'Communal Hospitality',
    insular: 'Closed Fellowship',
  };

  const out: string[] = [rng.pick(paradigmTenets[form])];

  // Add biome-authentic ecological or outreach tenet as second
  const b = context.biome;
  const isForest = Boolean(b && b.includes('forest'));
  const isArid = b === 'desert';
  const isTundra = b === 'tundra' || b === 'ice';
  const isSteppe = b === 'temperate-grassland' || b === 'savanna' || b === 'mediterranean-scrub';
  if (context.hasHarbor && (form === 'animism' || form === 'pantheon' || form === 'patron')) {
    out.push('Tidal Offerings');
  } else if (context.isHighland && (form === 'discipline' || form === 'animism')) {
    out.push('Highland Sanctuaries');
  } else if ((context.hasRiver || b === 'wetland') && form === 'animism') {
    out.push('Sacred Waters');
  } else if (isArid && (form === 'animism' || form === 'discipline' || form === 'veneration')) {
    out.push('Oasis Custodianship');
  } else if (isTundra && (form === 'animism' || form === 'veneration')) {
    out.push('Hearth-Keeping');
  } else if (isForest && form === 'animism') {
    out.push('Sacred Groves');
  } else if (isSteppe && form === 'animism') {
    out.push('Open-Sky Rites');
  } else {
    out.push(outreachTenet[outreach]);
  }

  const third = exclusivityTenet[exclusivity];
  if (!out.includes(third)) {
    out.push(third);
  }

  return out.slice(0, 3);
}

const DIALECT_QUALIFIERS: Readonly<Record<CultureType, readonly string[]>> = {
  naval: ['Coastal', 'Maritime', 'Pelagic', 'Seaboard'],
  highland: ['Highland', 'Upland', 'Mountain', 'Crag'],
  river: ['River', 'Valley', 'Delta', 'Riparian'],
  lake: ['Lakeshore', 'Basin', 'Mere', 'Inland'],
  nomadic: ['Steppe', 'Plains', 'Nomad', 'Frontier'],
  hunting: ['Forest', 'Woodland', 'Timber', 'Sylvan'],
  generic: ['Low', 'Court', 'Marcher', 'Northern', 'Southern', 'Eastern', 'Western'],
};

const CLASSICAL_PREFIXES = ['Classical', 'Old', 'High'] as const;

function formGlottonym(stem: string, rng: Prng): string {
  const clean = stem.replace(/[^a-zA-Z\u00C0-\u024F]/g, '');
  const baseWord = clean.length >= 3 ? clean : 'Vael';
  const endsVowel = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]$/i.test(baseWord);
  if (endsVowel) {
    const trimmed = baseWord.replace(TRAILING_VOWELS_RE, '');
    const root = trimmed.length >= 3 ? trimmed : baseWord;
    const suffix = rng.pick(['an', 'ic', 'ian', 'ish', 'i', 'ese'] as const);
    return `${root}${suffix}`;
  }
  const suffix = rng.pick(['ic', 'ian', 'an', 'ish', 'i', 'ese'] as const);
  return `${baseWord}${suffix}`;
}

export interface LanguageNamingOptions {
  kind?: LanguageKind;
  status?: LanguageStatus;
  parentName?: string;
  cultureType?: CultureType;
}

/**
 * Generates an in-world language, classical liturgical, or dialect name from a Namebase's Markov
 * syllables (never emitting Earth nationality strings).
 */
export function generateLanguageName(
  base: Namebase,
  rng: Prng,
  usedNames: Set<string>,
  options: LanguageNamingOptions = {},
): string {
  const kind = options.kind ?? 'language';
  const status = options.status ?? 'living';
  const parentBase = options.parentName
    ? options.parentName.replace(/^(Classical|Old|High)\s+/i, '').trim()
    : undefined;

  for (let attempt = 0; attempt < 16; attempt++) {
    let candidate: string;
    if (status === 'liturgical' || status === 'extinct') {
      const root =
        attempt < 6 && parentBase
          ? parentBase
          : formGlottonym(generateMarkovWord(base, rng), rng);
      const prefix = CLASSICAL_PREFIXES[(rng.int(0, CLASSICAL_PREFIXES.length - 1) + attempt) % CLASSICAL_PREFIXES.length]!;
      candidate = `${prefix} ${root}`;
    } else if (kind === 'dialect' && parentBase) {
      const useRegional = attempt < 10 && rng.next() < 0.6;
      if (useRegional) {
        const quals = DIALECT_QUALIFIERS[options.cultureType ?? 'generic'];
        const qual = quals[(rng.int(0, quals.length - 1) + attempt) % quals.length]!;
        candidate = `${qual} ${parentBase}`;
      } else {
        candidate = formGlottonym(generateMarkovWord(base, rng), rng);
      }
    } else {
      candidate = formGlottonym(generateMarkovWord(base, rng), rng);
    }

    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }

  const fallbackRoot = parentBase ?? formGlottonym(generateMarkovWord(base, rng), rng);
  for (let i = 2; i <= 99; i++) {
    const fallback = `${fallbackRoot} ${toRoman(i)}`;
    if (!usedNames.has(fallback)) {
      usedNames.add(fallback);
      return fallback;
    }
  }
  usedNames.add(fallbackRoot);
  return fallbackRoot;
}

const ETHNONYM_VOWEL_SUFFIXES = ['n', 'an', 'i', 'te', 'ni', 'ri'] as const;
const ETHNONYM_CONSONANT_SUFFIXES = ['i', 'an', 'ian', 'ite', 'en', 'ai', 'ish', 'ic'] as const;
const ETHNONYM_QUALIFIERS: Readonly<Record<CultureType, readonly string[]>> = {
  naval: ['Coastal', 'Maritime', 'Pelagic'],
  highland: ['Highland', 'Upland', 'Alpine'],
  river: ['River', 'Valley', 'Delta'],
  lake: ['Lakeshore', 'Basin', 'Mere'],
  nomadic: ['Steppe', 'Plains', 'Veld'],
  hunting: ['Woodland', 'Forest', 'Weald'],
  generic: ['Marcher', 'Lowland', 'Northern', 'Southern'],
};

function formEthnonym(stem: string, rng: Prng, suffixOffset: number): string {
  const clean = stem.replace(/[^a-zA-Z\u00C0-\u024F]/g, '');
  const baseWord = clean.length >= 3 ? clean : 'Vael';
  const endsVowel = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]$/i.test(baseWord);
  if (endsVowel) {
    const trimmed = baseWord.replace(TRAILING_VOWELS_RE, '');
    const root = trimmed.length >= 3 ? trimmed : baseWord;
    const suffix =
      ETHNONYM_VOWEL_SUFFIXES[
        (rng.int(0, ETHNONYM_VOWEL_SUFFIXES.length - 1) + suffixOffset) %
          ETHNONYM_VOWEL_SUFFIXES.length
      ]!;
    return `${root}${suffix}`;
  }
  const suffix =
    ETHNONYM_CONSONANT_SUFFIXES[
      (rng.int(0, ETHNONYM_CONSONANT_SUFFIXES.length - 1) + suffixOffset) %
        ETHNONYM_CONSONANT_SUFFIXES.length
    ]!;
  return `${baseWord}${suffix}`;
}

export interface CultureEthnonymOptions {
  avoidNames?: ReadonlySet<string>;
  qualifier?: boolean;
  parentStem?: string;
}

/**
 * Generates an in-world culture ethnonym directly from its own Language/Namebase Markov roots
 * (never emitting Earth nationality strings or terrain+Earth-stem composites).
 */
export function generateCultureEthnonym(
  base: Namebase,
  cultureType: CultureType,
  rng: Prng,
  usedNames: Set<string>,
  options: CultureEthnonymOptions = {},
): string {
  const avoid = options.avoidNames;
  const isTaken = (name: string): boolean => usedNames.has(name) || Boolean(avoid?.has(name));

  for (let attempt = 0; attempt < 24; attempt++) {
    let candidate: string;
    if (options.qualifier && options.parentStem) {
      const quals = ETHNONYM_QUALIFIERS[cultureType];
      const qual = quals[(rng.int(0, quals.length - 1) + attempt) % quals.length]!;
      candidate = `${qual} ${options.parentStem}`;
    } else {
      const stem = generateMarkovWord(base, rng);
      candidate = formEthnonym(stem, rng, attempt);
    }
    if (!isTaken(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
  }

  const fallbackStem = options.parentStem ?? formEthnonym(generateMarkovWord(base, rng), rng, 0);
  const quals = ETHNONYM_QUALIFIERS[cultureType];
  for (const qual of quals) {
    const qualified = `${qual} ${fallbackStem}`;
    if (!isTaken(qualified)) {
      usedNames.add(qualified);
      return qualified;
    }
  }
  for (let i = 2; i <= 99; i++) {
    const fallback = `${fallbackStem} ${toRoman(i)}`;
    if (!isTaken(fallback)) {
      usedNames.add(fallback);
      return fallback;
    }
  }
  usedNames.add(fallbackStem);
  return fallbackStem;
}

const CITY_STATE_PROVINCE_FORMS = ['Free Territory', 'City-District'] as const;

const CAPITAL_PROVINCE_FORMS: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Crownland', 'Royal Demesne', 'Grand Duchy'],
  republic: ['Capital District', 'Metropolitan Province', 'Federal District'],
  oligarchy: ['Charter-District', 'High Bailiwick', 'Council Territory'],
  theocracy: ['High See', 'Archdiocese', 'Sacred See'],
  magocracy: ['Grand Conclave', 'High Circle', 'Spire-District'],
  stratocracy: ['High Command', 'Citadel District', 'Central Command'],
  confederation: ['Federal Canton', 'Capital Shire', 'Seat-Land'],
};

const BORDER_PROVINCE_FORMS: Partial<Readonly<Record<PolityRegime, readonly string[]>>> = {
  monarchy: ['March', 'Margraviate'],
  stratocracy: ['Border Command', 'March'],
};

const STANDARD_PROVINCE_FORMS: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Duchy', 'County', 'Earldom', 'Principality', 'Barony'],
  republic: ['Province', 'State', 'Department', 'Canton', 'District'],
  oligarchy: ['Bailiwick', 'Prefecture', 'Territory', 'Charter-Land'],
  theocracy: ['Diocese', 'Bishopric', 'Prelature', 'Exarchate'],
  magocracy: ['Circle', 'Reach', 'Conclave', 'Canton'],
  stratocracy: ['Command', 'Military District', 'Garrison', 'Prefecture'],
  confederation: ['Canton', 'Free Land', 'Shire', 'League-Land'],
};

const PROVINCE_REGIONAL_SUFFIXES = ['ia', 'land', 'mark', 'shire', 'vale', 'reach', 'an'] as const;

export interface ProvinceNamingOptions {
  isCapitalProvince?: boolean;
  isBorderProvince?: boolean;
  isCityState?: boolean;
  usedNames?: Set<string>;
}

/**
 * Generates a culturally and regime-matched Province name, form, and formal fullName.
 * Form precedence: `isCityState` > `isCapitalProvince` > `isBorderProvince` > standard.
 */
export function generateProvinceName(
  base: Namebase,
  regime: PolityRegime,
  seatName: string,
  rng: Prng,
  options: ProvinceNamingOptions = {},
): { name: string; form: string; fullName: string } {
  const usedNames = options.usedNames;
  let form: string;
  if (options.isCityState) {
    form = rng.pick(CITY_STATE_PROVINCE_FORMS);
  } else if (options.isCapitalProvince) {
    form = rng.pick(CAPITAL_PROVINCE_FORMS[regime]);
  } else if (options.isBorderProvince && BORDER_PROVINCE_FORMS[regime]) {
    const borderChance = regime === 'stratocracy' ? 0.55 : 0.45;
    form =
      rng.next() < borderChance
        ? rng.pick(BORDER_PROVINCE_FORMS[regime]!)
        : rng.pick(STANDARD_PROVINCE_FORMS[regime]);
  } else {
    form = rng.pick(STANDARD_PROVINCE_FORMS[regime]);
  }

  const cleanSeat =
    seatName.trim().length > 0 ? capitalizeWord(seatName.trim()) : generateMarkovWord(base, rng);

  const regimeRules = base.stateSuffixRules.filter(
    (r) => r.regimes && r.regimes.length > 0 && r.regimes.includes(regime),
  );
  const unconditionalRules = base.stateSuffixRules.filter(
    (r) => !r.regimes || r.regimes.length === 0,
  );
  const suffixPool: readonly StateSuffixRule[] =
    regimeRules.length > 0
      ? regimeRules
      : unconditionalRules.length > 0
        ? unconditionalRules
        : [{ suffix: 'ia', weight: 1 }];

  const tryAccept = (cand: string): string | null => {
    const trimmed = cand.trim();
    if (!trimmed) return null;
    if (usedNames && usedNames.has(trimmed)) return null;
    usedNames?.add(trimmed);
    return trimmed;
  };

  let name: string | null = null;
  const preferSeatDerived = rng.next() < 0.55;

  if (preferSeatDerived) {
    const pickedRule = pickWeightedRule(suffixPool, rng);
    name = tryAccept(applyStateSuffix(cleanSeat, pickedRule.suffix));
    if (!name) {
      for (const rule of [...suffixPool, ...unconditionalRules]) {
        name = tryAccept(applyStateSuffix(cleanSeat, rule.suffix));
        if (name) break;
      }
    }
    if (!name) {
      for (const suf of PROVINCE_REGIONAL_SUFFIXES) {
        name = tryAccept(applyStateSuffix(cleanSeat, suf));
        if (name) break;
      }
    }
  }

  if (!name) {
    for (let attempt = 0; attempt < 16; attempt++) {
      const stem = generateMarkovWord(base, rng);
      const cand =
        attempt < 8 && rng.next() < 0.45
          ? applyStateSuffix(stem, pickWeightedRule(suffixPool, rng).suffix)
          : stem;
      name = tryAccept(cand);
      if (name) break;
    }
  }

  if (!name) {
    const fallbackBase = applyStateSuffix(cleanSeat, suffixPool[0]?.suffix ?? 'ia');
    for (let i = 2; i <= 99; i++) {
      name = tryAccept(`${fallbackBase} ${toRoman(i)}`);
      if (name) break;
    }
    if (!name) {
      name = fallbackBase;
      usedNames?.add(name);
    }
  }

  return { name, form, fullName: `${form} of ${name}` };
}

const MUNICIPALITY_FORMS: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Shire', 'Borough', 'Barony', 'Hundred'],
  republic: ['Commune', 'Municipality', 'Township', 'District'],
  oligarchy: ['Ward', 'Bailiwick', 'Charter-Town', 'Borough'],
  theocracy: ['Parish', 'Deanery', 'Chapter'],
  magocracy: ['Precinct', 'Canton', 'Ward', 'Circle-Town'],
  stratocracy: ['Sector', 'Garrison', 'Post', 'District'],
  confederation: ['Commune', 'Parish', 'Township', 'Borough'],
};

const CAPITAL_MUNICIPALITY_FORMS: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Royal Borough'],
  republic: ['Metropolis', 'Capital Commune'],
  oligarchy: ['Free Borough'],
  theocracy: ['Cathedral Parish'],
  magocracy: ['High Precinct'],
  stratocracy: ['Central Garrison'],
  confederation: ['Capital Commune'],
};

export interface MunicipalityNamingOptions {
  isCapital?: boolean;
  isProvincialSeat?: boolean;
  usedNames?: Set<string>;
}

/**
 * Generates a seat-anchored, regime-matched Municipality name, form, and formal fullName.
 */
export function generateMunicipalityName(
  regime: PolityRegime,
  seatName: string,
  rng: Prng,
  options: MunicipalityNamingOptions = {},
): { name: string; form: string; fullName: string } {
  let form: string;
  if (options.isCapital) {
    form = rng.pick(CAPITAL_MUNICIPALITY_FORMS[regime]);
  } else if (options.isProvincialSeat && regime === 'monarchy') {
    form = rng.pick(['Shire', 'Borough'] as const);
  } else {
    form = rng.pick(MUNICIPALITY_FORMS[regime]);
  }

  const baseName = seatName.trim().length > 0 ? capitalizeWord(seatName.trim()) : 'Township';
  const usedNames = options.usedNames;
  let name = baseName;
  if (usedNames && usedNames.has(name)) {
    for (let i = 2; i <= 99; i++) {
      const cand = `${baseName} ${toRoman(i)}`;
      if (!usedNames.has(cand)) {
        name = cand;
        break;
      }
    }
  }
  usedNames?.add(name);
  return { name, form, fullName: `${form} of ${name}` };
}
