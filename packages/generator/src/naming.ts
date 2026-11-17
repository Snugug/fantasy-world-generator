import type {
  Deity,
  Namebase,
  PolityRegime,
  Prng,
  ReligionForm,
  StateSuffixRule,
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
 * Generates a culturally grounded pantheon/deity set for the given {@link ReligionForm}.
 */
export function generateDeitySet(
  base: Namebase,
  form: ReligionForm,
  rng: Prng,
): Deity[] {
  if (form === 'non-theism') {
    return [];
  }

  const usedDeityNames = new Set<string>();

  if (form === 'monotheism') {
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        epithet: rng.pick(MONOTHEISM_EPITHETS),
        sphere: 'Creation & Providence',
        rank: 'supreme',
      },
    ];
  }

  if (form === 'pantheism') {
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        epithet: rng.pick(PANTHEISM_EPITHETS),
        sphere: 'Cosmos & Immanence',
        rank: 'supreme',
      },
    ];
  }

  if (form === 'dualism') {
    const [first, second] = rng.pick(DUALISM_PAIRS);
    return [
      {
        id: 'deity-1',
        name: generateMarkovWord(base, rng, usedDeityNames),
        epithet: first.epithet,
        sphere: first.sphere,
        rank: 'supreme',
      },
      {
        id: 'deity-2',
        name: generateMarkovWord(base, rng, usedDeityNames),
        epithet: second.epithet,
        sphere: second.sphere,
        rank: 'supreme',
      },
    ];
  }

  // 'polytheism': 1 supreme deity named from `base` + 3..5 lesser deities with distinct spheres
  const deities: Deity[] = [
    {
      id: 'deity-1',
      name: generateMarkovWord(base, rng, usedDeityNames),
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
      epithet: rng.pick(tpl.epithets),
      sphere,
      rank: 'lesser',
    });
  }

  return deities;
}
