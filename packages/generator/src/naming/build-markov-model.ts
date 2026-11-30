// `SphereTemplate`, `MarkovModel`, `isVowel`, `containsVowel`, `normalizeCorpusWords`, `pushTransition` and what goes with them.
import type { PolityRegime } from '@fantasy-maps/core';

const VOWEL_RE = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]/i;

export const VOWEL_START_RE = /^[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]/i;

export const TRAILING_VOWELS_RE = /[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]+$/i;

const NON_WORD_CHAR_RE = /[^\p{L}-]/gu;

const FALLBACK_WORDS = ['ala', 'bel', 'cor', 'dar', 'eln'] as const;

const FALLBACK_VOWELS = ['a', 'e', 'i', 'o', 'u'] as const;

const FALLBACK_CONSONANTS = ['k', 'l', 'm', 'n', 'r', 's', 't'] as const;

export const DEFAULT_REGIME_TITLES: Readonly<Record<PolityRegime, readonly string[]>> = {
  monarchy: ['Kingdom', 'Principality', 'Grand Duchy', 'Empire'],
  republic: ['Republic', 'Commonwealth', 'Free Republic'],
  oligarchy: ['Oligarchy', 'Merchant League', 'Council State'],
  theocracy: ['Theocracy', 'Holy See', 'Sacred Mandate'],
  magocracy: ['Magocracy', 'Arcane Conclave', 'Sorcerous Dominion'],
  stratocracy: ['Stratocracy', 'Marshalcy', 'Iron Directorate'],
  confederation: ['Confederation', 'League', 'Federation'],
};

export const MONOTHEISM_EPITHETS = [
  'The Eternal One',
  'Maker of All',
  'The Undivided Light',
  'Sovereign of Heaven & Earth',
  'The All-Seeing',
  'First & Last',
] as const;

export const PANTHEISM_EPITHETS = [
  'The World-Soul',
  'Spirit of All Things',
  'The Living Cosmos',
  'Breath of Nature',
  'The Boundless Whole',
] as const;

export const DUALISM_PAIRS: readonly [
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

export const SUPREME_POLYTHEISM_EPITHETS = [
  'Sovereign of the Firmament',
  'Crown of the Heavens',
  'First Among the Gods',
  'High Arbiter of Fate',
  'Warden of the High Throne',
] as const;

export const SUPREME_POLYTHEISM_SPHERES = [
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

export interface SphereTemplate {
  readonly names: readonly string[];
  readonly epithets: readonly string[];
}

export const LESSER_DEITY_TEMPLATES: Readonly<Record<string, SphereTemplate>> = {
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

export interface MarkovModel {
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

export function isVowel(ch: string): boolean {
  return VOWEL_RE.test(ch);
}

export function containsVowel(str: string): boolean {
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

export function buildMarkovModel(rawWords: readonly string[]): MarkovModel {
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

export function trailingRunLength(chars: readonly string[], matchVowel: boolean): number {
  let run = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    if (ch === '-' || ch === ' ') break;
    if (isVowel(ch) === matchVowel) run++;
    else break;
  }
  return run;
}

export function hyphenCount(chars: readonly string[]): number {
  let count = 0;
  for (const ch of chars) {
    if (ch === '-') count++;
  }
  return count;
}

export function lastSegmentLength(chars: readonly string[]): number {
  let len = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] === '-') break;
    len++;
  }
  return len;
}

export function lastSegmentHasVowel(chars: readonly string[]): boolean {
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i]!;
    if (ch === '-') break;
    if (isVowel(ch)) return true;
  }
  return false;
}
