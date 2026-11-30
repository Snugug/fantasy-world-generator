// `generateReligionName`, `generateReligionTenets`, `formGlottonym`, `LanguageNamingOptions`, `generateLanguageName`, `formEthnonym` and what goes with them.
import { TRAILING_VOWELS_RE } from './build-markov-model.js';
import { generateMarkovWord, type ReligionNamingContext, toRoman } from './generate-polity-name.js';
import type {
  CultureType,
  Deity,
  LanguageKind,
  LanguageStatus,
  Namebase,
  Prng,
  ReligionExclusivity,
  ReligionForm,
  ReligionOriginKind,
  ReligionOutreach,
} from '@fantasy-maps/core';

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

export const ETHNONYM_QUALIFIERS: Readonly<Record<CultureType, readonly string[]>> = {
  naval: ['Coastal', 'Maritime', 'Pelagic'],
  highland: ['Highland', 'Upland', 'Alpine'],
  river: ['River', 'Valley', 'Delta'],
  lake: ['Lakeshore', 'Basin', 'Mere'],
  nomadic: ['Steppe', 'Plains', 'Veld'],
  hunting: ['Woodland', 'Forest', 'Weald'],
  generic: ['Marcher', 'Lowland', 'Northern', 'Southern'],
};

export function formEthnonym(stem: string, rng: Prng, suffixOffset: number): string {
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
