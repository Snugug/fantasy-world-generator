// `generateDeitySet`.
import {
  ANIMISM_SPIRIT_SPHERES,
  COMMUNION_ASPECTS,
  DISCIPLINE_MASTER_EPITHETS,
  DISCIPLINE_SPHERES,
  MYSTERY_COVENANTS,
  PATRON_ARCHETYPES,
  VENERATION_ANCESTOR_SPHERES,
} from './animism-spirit-spheres.js';
import {
  DUALISM_PAIRS,
  LESSER_DEITY_TEMPLATES,
  MONOTHEISM_EPITHETS,
  PANTHEISM_EPITHETS,
  PANTHEON_SPHERES,
  SUPREME_POLYTHEISM_EPITHETS,
  SUPREME_POLYTHEISM_SPHERES,
} from './build-markov-model.js';
import { generateMarkovWord, type ReligionNamingContext } from './generate-polity-name.js';
import type { Deity, Namebase, Prng, ReligionForm } from '@fantasy-maps/core';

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
