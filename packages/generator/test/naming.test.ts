import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  RELIGION_FORMS,
  createPrng,
  type Namebase,
  type PolityRegime,
} from '@fantasy-maps/core';
import {
  BUILT_IN_NAMEBASES,
  DEFAULT_NAMEBASES,
  cloneBuiltInNamebases,
  getBuiltInNamebase,
  getNamebasesForStyle,
} from '../src/namebases.js';
import {
  PANTHEON_SPHERES,
  generateBurgName,
  generateDeitySet,
  generateMarkovWord,
  generatePolityName,
  generateRiverName,
} from '../src/naming.js';

const ALL_REGIMES: readonly PolityRegime[] = [
  'monarchy',
  'republic',
  'oligarchy',
  'theocracy',
  'magocracy',
  'stratocracy',
  'confederation',
];

const EXPECTED_NAMEBASE_STYLE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  // 23 Ancient & Historical
  ['sanskrit', 'south-asian'],
  ['ancient-hebrew', 'egyptian-mesopotamian'],
  ['classical-arabic', 'islamic-persianate'],
  ['classical-persian', 'islamic-persianate'],
  ['akkadian-sumerian', 'egyptian-mesopotamian'],
  ['ancient-egyptian', 'egyptian-mesopotamian'],
  ['classical-greek', 'greco-roman'],
  ['classical-latin', 'greco-roman'],
  ['medieval-romance', 'medieval-european'],
  ['old-germanic', 'medieval-european'],
  ['old-norse', 'norse-scandinavian'],
  ['old-east-slavic', 'eastern-slavic'],
  ['khmer-mon', 'southeast-asian'],
  ['classical-chinese', 'east-asian'],
  ['turko-mongolic', 'nomadic'],
  ['mande-yoruba', 'west-african'],
  ['bantu-swahili', 'east-southern-african'],
  ['muskogean-cahokian', 'mississippian'],
  ['ancestral-puebloan', 'puebloan'],
  ['classical-nahuatl', 'central-mexican'],
  ['classic-mayan', 'maya'],
  ['imperial-quechua', 'andean'],
  ['proto-polynesian', 'polynesian'],
  // 17 Tolkien, Planar & Non-Human Fantasy
  ['sylvan-elven', 'sylvan-canopy'],
  ['high-elvish', 'sylvan-canopy'],
  ['khuzdul-dwarven', 'subterranean-hold'],
  ['black-orcish', 'cyclopean-primordial'],
  ['draconic', 'cyclopean-primordial'],
  ['shire-halfling', 'hillside-burrow'],
  ['goblinoid', 'subterranean-hold'],
  ['underdark-drow', 'subterranean-hold'],
  ['giant-jotun', 'cyclopean-primordial'],
  ['celestial-empyrean', 'xianxia-celestial'],
  ['infernal-abyssal', 'cyclopean-primordial'],
  ['axiomatic-modron', 'clockwork-automaton'],
  ['xianxia-immortal', 'xianxia-celestial'],
  ['abyssal-naga', 'naga-amphibious'],
  ['primordial-titan', 'cyclopean-primordial'],
  ['chitin-hive', 'insectoid-hive'],
  ['verdant-flora', 'living-flora'],
];

function checkDisallowedRepeats(word: string, repeatableLetters: string): string | null {
  const repeatable = new Set(repeatableLetters.toLowerCase());
  const lower = word.toLowerCase();
  let run = 1;
  for (let i = 1; i < lower.length; i++) {
    const ch = lower[i]!;
    if (ch === lower[i - 1]) {
      run++;
      if (run > 2) {
        return `Run length ${run} for '${ch}' in '${word}'`;
      }
      if (!repeatable.has(ch)) {
        return `Disallowed duplicate '${ch}${ch}' in '${word}' (repeatable='${repeatableLetters}')`;
      }
    } else {
      run = 1;
    }
  }
  return null;
}

describe('Built-in Namebases & Architectural Style Mapping (§10.4)', () => {
  it('provides 40 unique curated namebases with >= 45 lowercase stems and valid metadata', () => {
    expect(DEFAULT_NAMEBASES).toBe(BUILT_IN_NAMEBASES);
    expect(DEFAULT_NAMEBASES).toHaveLength(40);

    const ids = DEFAULT_NAMEBASES.map((nb) => nb.id);
    expect(new Set(ids).size).toBe(40);

    for (const [expectedId, expectedStyle] of EXPECTED_NAMEBASE_STYLE_PAIRS) {
      const nb = getBuiltInNamebase(expectedId);
      expect(nb.id).toBe(expectedId);
      expect(nb.architecturalStyleHint).toBe(expectedStyle);
    }

    for (const nb of DEFAULT_NAMEBASES) {
      expect(nb.words.length).toBeGreaterThanOrEqual(45);
      for (const stem of nb.words) {
        expect(stem).toBe(stem.toLowerCase());
      }
      expect(nb.minLength).toBeGreaterThanOrEqual(3);
      expect(nb.minLength).toBeLessThanOrEqual(5);
      expect(nb.maxLength).toBeGreaterThanOrEqual(9);
      expect(nb.maxLength).toBeLessThanOrEqual(14);
      expect(nb.minLength).toBeLessThanOrEqual(nb.maxLength);
      expect(nb.stateSuffixRules.length).toBeGreaterThanOrEqual(1);

      for (const regime of ALL_REGIMES) {
        const titles = nb.regimeTitles[regime];
        expect(titles).toBeDefined();
        expect(titles!.length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it('maps every one of the 27 ARCHITECTURAL_STYLES (including clockwork-automaton) to >= 1 namebase', () => {
    expect(ARCHITECTURAL_STYLES).toHaveLength(27);
    for (const style of ARCHITECTURAL_STYLES) {
      const matches = getNamebasesForStyle(style);
      expect(matches.length).toBeGreaterThanOrEqual(1);
      for (const match of matches) {
        expect(match.architecturalStyleHint).toBe(style);
      }
    }

    const clockworkMatches = getNamebasesForStyle('clockwork-automaton');
    expect(clockworkMatches.map((nb) => nb.id)).toContain('axiomatic-modron');
  });

  it('falls back safely on unknown IDs and deep-clones namebases without mutating constants', () => {
    expect(getBuiltInNamebase('nonexistent-id').id).toBe(DEFAULT_NAMEBASES[0]!.id);

    const cloned = cloneBuiltInNamebases();
    expect(cloned).toHaveLength(DEFAULT_NAMEBASES.length);
    const originalFirst = DEFAULT_NAMEBASES[0]!;
    const originalWordsCount = originalFirst.words.length;
    const originalRuleSuffix = originalFirst.stateSuffixRules[0]!.suffix;
    const originalTitleCount = originalFirst.regimeTitles.monarchy!.length;

    cloned[0]!.words.push('mutatedstem');
    cloned[0]!.stateSuffixRules[0]!.suffix = 'mutated';
    cloned[0]!.regimeTitles.monarchy!.push('Mutated Crown');

    expect(originalFirst.words.length).toBe(originalWordsCount);
    expect(originalFirst.words).not.toContain('mutatedstem');
    expect(originalFirst.stateSuffixRules[0]!.suffix).toBe(originalRuleSuffix);
    expect(originalFirst.regimeTitles.monarchy!.length).toBe(originalTitleCount);
  });
});

describe('Markov Namebase Engine & Naming Generators (§10.4)', () => {
  it('produces byte-identical burg, polity, river, and deity names for identical seeds', () => {
    const runBatch = (seed: number) => {
      const rng = createPrng(seed);
      const bases = [
        getBuiltInNamebase('sanskrit'),
        getBuiltInNamebase('classical-arabic'),
        getBuiltInNamebase('classical-nahuatl'),
        getBuiltInNamebase('sylvan-elven'),
        getBuiltInNamebase('high-elvish'),
        getBuiltInNamebase('khuzdul-dwarven'),
        getBuiltInNamebase('black-orcish'),
        getBuiltInNamebase('draconic'),
        getBuiltInNamebase('axiomatic-modron'),
        getBuiltInNamebase('chitin-hive'),
        getBuiltInNamebase('verdant-flora'),
      ];
      const burgs: string[] = [];
      const polities: Array<{ name: string; fullTitle: string }> = [];
      const rivers: string[] = [];
      const deities = [];

      const used = new Set<string>();
      for (const base of bases) {
        const cap = generateBurgName(base, rng, used);
        burgs.push(cap, generateBurgName(base, rng, used));
        polities.push(
          generatePolityName(base, 'monarchy', cap, rng, { usedNames: used }),
          generatePolityName(base, 'republic', cap, rng, { isCityState: true, usedNames: used }),
        );
        rivers.push(generateRiverName(base, rng, used));
        for (const form of RELIGION_FORMS) {
          deities.push(generateDeitySet(base, form, rng));
        }
      }
      return { burgs, polities, rivers, deities };
    };

    const r1 = runBatch(9001);
    const r2 = runBatch(9001);
    expect(r1).toEqual(r2);

    const r3 = runBatch(9002);
    expect(r3).not.toEqual(r1);
  });

  it('enforces length bounds, repeatableLetters, and uniqueness across all 40 built-in namebases', () => {
    const featuredIds = new Set([
      'sanskrit',
      'ancient-hebrew',
      'classical-arabic',
      'classical-nahuatl',
      'classic-mayan',
      'sylvan-elven',
      'high-elvish',
      'khuzdul-dwarven',
      'black-orcish',
      'draconic',
      'shire-halfling',
      'goblinoid',
      'underdark-drow',
      'giant-jotun',
      'celestial-empyrean',
      'infernal-abyssal',
      'axiomatic-modron',
      'xianxia-immortal',
      'abyssal-naga',
      'primordial-titan',
      'chitin-hive',
      'verdant-flora',
    ]);
    let verifiedFeatured = 0;

    for (const base of DEFAULT_NAMEBASES) {
      if (featuredIds.has(base.id)) verifiedFeatured++;
      const rng = createPrng(1337 + base.id.length * 31 + base.id.charCodeAt(0));
      const used = new Set<string>();

      for (let i = 0; i < 20; i++) {
        const word = generateMarkovWord(base, rng, used);
        expect(word.length).toBeGreaterThanOrEqual(base.minLength);
        expect(word.length).toBeLessThanOrEqual(base.maxLength);
        expect(word[0]).toBe(word[0]!.toUpperCase());
        expect(word).toMatch(/[aeiouy]/i);
        expect(checkDisallowedRepeats(word, base.repeatableLetters)).toBeNull();
      }
      expect(used.size).toBe(20);
    }

    expect(verifiedFeatured).toBe(featuredIds.size);
  });

  it('handles tiny user-edited 5-stem word arrays and changes output cleanly', () => {
    const cloned = cloneBuiltInNamebases();
    const customBase = cloned.find((nb) => nb.id === 'old-norse')!;
    const beforeRng = createPrng(4242);
    const beforeNames = Array.from({ length: 8 }, () => generateBurgName(customBase, beforeRng));

    customBase.words = ['kora', 'tala', 'mira', 'sona', 'vela'];
    customBase.minLength = 4;
    customBase.maxLength = 9;
    customBase.repeatableLetters = '';

    const afterRng = createPrng(4242);
    const used = new Set<string>();
    const afterNames = Array.from({ length: 12 }, () =>
      generateBurgName(customBase, afterRng, used),
    );

    expect(afterNames).not.toEqual(beforeNames.slice(0, 12));
    expect(used.size).toBe(12);
    for (const name of afterNames) {
      expect(name.length).toBeGreaterThanOrEqual(4);
      expect(name.length).toBeLessThanOrEqual(9);
      expect(name[0]).toBe(name[0]!.toUpperCase());
      expect(name).toMatch(/[aeiouy]/i);
      expect(checkDisallowedRepeats(name, customBase.repeatableLetters)).toBeNull();
    }
  });

  it('applies state suffix rules, strips colliding vowels, respects city-states, and formats regimeTitles', () => {
    const nahuatl = getBuiltInNamebase('classical-nahuatl');
    const rng = createPrng(777);
    const mexico = generatePolityName(nahuatl, 'monarchy', 'Mexico', rng);
    expect(mexico.name).toBe('Mexicotlan');
    expect(mexico.fullTitle).toMatch(/of Mexicotlan$/);

    const germanic = getBuiltInNamebase('old-germanic');
    const nord = generatePolityName(germanic, 'confederation', 'Nord', createPrng(778));
    expect(nord.name).toBe('Nordland');

    // Default -ia fallback and trailing vowel stripping
    const minimalBase: Namebase = {
      id: 'minimal-test',
      name: 'Minimal',
      words: ['roma', 'athena', 'sparta', 'theba', 'corin'],
      minLength: 4,
      maxLength: 10,
      repeatableLetters: 'l',
      stateSuffixRules: [{ suffix: 'tlan', weight: 1, regimes: ['monarchy'] }],
      regimeTitles: {
        republic: ['{name} Maritime League'],
      },
    };

    const monarchyPolity = generatePolityName(minimalBase, 'monarchy', 'Tenoch', createPrng(10));
    expect(monarchyPolity.name).toBe('Tenochtlan');
    expect(monarchyPolity.fullTitle).toBe('Kingdom of Tenochtlan');

    // Republic has no matching rule and no unconditional rule -> defaults to '-ia' + strips trailing 'a'
    const republicPolity = generatePolityName(minimalBase, 'republic', 'Roma', createPrng(11));
    expect(republicPolity.name).toBe('Romia');
    expect(republicPolity.fullTitle).toBe('Romia Maritime League');

    // City-state mode
    const cityState = generatePolityName(minimalBase, 'oligarchy', 'Venezia', createPrng(12), {
      isCityState: true,
    });
    expect(cityState.name).toBe('Free City of Venezia');
    expect(cityState.fullTitle).toBe('Free City of Venezia');

    // Culturally distinct fantasy titles
    const hive = getBuiltInNamebase('chitin-hive');
    const hiveMonarchy = generatePolityName(hive, 'monarchy', 'Kzzak', createPrng(13));
    expect(
      ['Hive-Matriarchy', 'Brood-Swarm', 'Queen-Spire'].some((t) =>
        hiveMonarchy.fullTitle.startsWith(t),
      ),
    ).toBe(true);

    const flora = getBuiltInNamebase('verdant-flora');
    const floraRepublic = generatePolityName(flora, 'republic', 'Silvana', createPrng(14));
    expect(
      ['Root-Commune', 'Mycelial Commons', 'Pollen Assembly'].some((t) =>
        floraRepublic.fullTitle.startsWith(t),
      ),
    ).toBe(true);

    const modron = getBuiltInNamebase('axiomatic-modron');
    const modronRep = generatePolityName(modron, 'republic', 'Regulus', createPrng(15));
    expect(
      ['Consensus Matrix', 'Vector Assembly', 'Synchronized Republic'].some((t) =>
        modronRep.fullTitle.startsWith(t),
      ),
    ).toBe(true);
  });

  it('generates distinct river names using the local namebase', () => {
    const sanskrit = getBuiltInNamebase('sanskrit');
    const rng = createPrng(555);
    const used = new Set<string>();
    const rivers = Array.from({ length: 10 }, () => generateRiverName(sanskrit, rng, used));
    expect(used.size).toBe(10);
    for (const r of rivers) {
      expect(r.endsWith(' River')).toBe(true);
      const stem = r.slice(0, -' River'.length);
      expect(stem.length).toBeGreaterThanOrEqual(sanskrit.minLength);
      expect(stem.length).toBeLessThanOrEqual(sanskrit.maxLength);
    }
  });

  it('generates culturally matched deity sets across all 5 RELIGION_FORMS', () => {
    const base = getBuiltInNamebase('classical-greek');

    const nonTheism = generateDeitySet(base, 'non-theism', createPrng(101));
    expect(nonTheism).toEqual([]);

    const mono = generateDeitySet(base, 'monotheism', createPrng(102));
    expect(mono).toHaveLength(1);
    expect(mono[0]!.rank).toBe('supreme');
    expect(mono[0]!.name.length).toBeGreaterThanOrEqual(base.minLength);
    expect(mono[0]!.name.length).toBeLessThanOrEqual(base.maxLength);

    const pan = generateDeitySet(base, 'pantheism', createPrng(103));
    expect(pan).toHaveLength(1);
    expect(pan[0]!.rank).toBe('supreme');
    expect(pan[0]!.name.length).toBeGreaterThanOrEqual(base.minLength);

    const dual = generateDeitySet(base, 'dualism', createPrng(104));
    expect(dual).toHaveLength(2);
    expect(dual[0]!.rank).toBe('supreme');
    expect(dual[1]!.rank).toBe('supreme');
    expect(dual[0]!.name).not.toBe(dual[1]!.name);
    expect(dual[0]!.sphere).not.toBe(dual[1]!.sphere);

    const poly = generateDeitySet(base, 'polytheism', createPrng(105));
    expect(poly.length).toBeGreaterThanOrEqual(4);
    expect(poly.length).toBeLessThanOrEqual(6);
    const supremes = poly.filter((d) => d.rank === 'supreme');
    const lessers = poly.filter((d) => d.rank === 'lesser');
    expect(supremes).toHaveLength(1);
    expect(lessers.length).toBeGreaterThanOrEqual(3);
    expect(lessers.length).toBeLessThanOrEqual(5);

    const spheres = new Set(poly.map((d) => d.sphere));
    expect(spheres.size).toBe(poly.length);
    for (const d of lessers) {
      expect(PANTHEON_SPHERES).toContain(d.sphere);
      expect(d.name.length).toBeGreaterThan(0);
      expect(d.epithet).toBeDefined();
      expect(d.epithet!.length).toBeGreaterThan(0);
    }
  });
});
