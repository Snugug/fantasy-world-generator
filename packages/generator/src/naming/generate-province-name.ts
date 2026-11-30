// `generateCultureEthnonym`, `ProvinceNamingOptions`, `generateProvinceName`, `MunicipalityNamingOptions`, `generateMunicipalityName`, `CITY_STATE_PROVINCE_FORMS` and what goes with them.
import { applyStateSuffix, generateMarkovWord, pickWeightedRule, toRoman } from './generate-polity-name.js';
import { type CultureEthnonymOptions, ETHNONYM_QUALIFIERS, formEthnonym } from './generate-religion-name.js';
import { capitalizeWord } from './run-markov-walk.js';
import type { CultureType, Namebase, PolityRegime, Prng, StateSuffixRule } from '@fantasy-maps/core';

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
