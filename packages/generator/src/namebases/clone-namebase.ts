// `cloneNamebase`, `getBuiltInNamebase`, `cloneBuiltInNamebases`, `getNamebasesForStyle`, `DEFAULT_NAMEBASES_7`, `DEFAULT_NAMEBASES` and what goes with them.
import { DEFAULT_NAMEBASES_1 } from './default-namebases-1.js';
import { DEFAULT_NAMEBASES_2 } from './default-namebases-2.js';
import { DEFAULT_NAMEBASES_3 } from './default-namebases-3.js';
import { DEFAULT_NAMEBASES_4 } from './default-namebases-4.js';
import { DEFAULT_NAMEBASES_5 } from './default-namebases-5.js';
import { DEFAULT_NAMEBASES_6 } from './default-namebases-6.js';
import type { ArchitecturalStyle, Namebase, PolityRegime, StateSuffixRule } from '@fantasy-maps/core';

const DEFAULT_NAMEBASES_7: readonly Namebase[] = [
  {
    id: 'abyssal-naga',
    name: 'Abyssal Naga',
    architecturalStyleHint: 'naga-amphibious',
    words: [
      'sshaal', 'vashara', 'thalassa', 'sirenna', 'mirela', 'nereis',
      'kassara', 'zhalis', 'shalor', 'issara', 'oshira', 'vessal',
      'naushara', 'tidalon', 'coralla', 'pelagia', 'marisul', 'syphira',
      'lissara', 'ashala', 'koraia', 'vyrissa', 'sshira', 'zulassa',
      'charyba', 'nereva', 'shalaris', 'tashal', 'ossara', 'kallisa',
      'maelora', 'syrassa', 'vassira', 'ulmaris', 'nissala', 'thassor',
      'shirena', 'kassor', 'yssara', 'drassil', 'phalassa', 'sshor',
      'veylara', 'corael', 'zashal', 'lassira', 'oshalis', 'marassa',
      'ssalis', 'tethyra', 'calyss', 'vorassa',
    ],
    minLength: 4,
    maxLength: 12,
    repeatableLetters: 'aelnors',
    stateSuffixRules: [
      { suffix: 'liss', weight: 3, regimes: ['monarchy', 'magocracy'] },
      { suffix: 'thal', weight: 3, regimes: ['theocracy', 'stratocracy'] },
      { suffix: 'mar', weight: 2, regimes: ['oligarchy', 'republic'] },
      { suffix: 'reef', weight: 2, regimes: ['confederation'] },
      { suffix: 'ia', weight: 1 },
    ],
    regimeTitles: {
      monarchy: ['Coral Matriarchy', 'Abyssal Throne', 'Pearl-Crown Empire'],
      republic: ['Tide-Pool Assembly', 'Lagoon Commonwealth', 'Siren Concord'],
      oligarchy: ['Pearl-Vault Syndicate', 'Current-Merchant Council', 'Reef Guildry'],
      theocracy: ['Deep-Trench Temple', 'Leviathan Covenant', 'Tidal Lotus See'],
      magocracy: ['Tide-Weaver Conclave', 'Abyssal Pearl Circle', 'Maelstrom Spire'],
      stratocracy: ['Trident Vanguard', 'Riptide Legion', 'Sunken Citadel'],
      confederation: ['Atoll-Reef League', 'Estuary Confederation', 'Seven-Currents Pact'],
    },
  },
  {
    id: 'primordial-titan',
    name: 'Primordial Titan',
    architecturalStyleHint: 'cyclopean-primordial',
    words: [
      'okeanos', 'hyperion', 'kronos', 'thalasson', 'brontes', 'arges',
      'steropes', 'aigaion', 'porphyr', 'typhon', 'ophion', 'kottos',
      'gygas', 'krios', 'koios', 'iapetos', 'menoitios', 'tethys',
      'theia', 'phoebe', 'mnemos', 'atlan', 'boreas', 'notos',
      'zephyros', 'euros', 'pyros', 'lithos', 'basaltos', 'megalos',
      'kolossos', 'goliath', 'talos', 'antaios', 'alkyon', 'enkelad',
      'mimas', 'pallas', 'damas', 'polybot', 'ephialt', 'acheron',
      'phlegeth', 'kokytos', 'tartar', 'erebos', 'uranos', 'pontus',
      'nereus', 'thaumas', 'kratos', 'thraxon',
    ],
    minLength: 4,
    maxLength: 12,
    repeatableLetters: 'aelnorst',
    stateSuffixRules: [
      { suffix: 'os', weight: 3, regimes: ['monarchy', 'stratocracy'] },
      { suffix: 'olith', weight: 3, regimes: ['theocracy', 'magocracy'] },
      { suffix: 'gard', weight: 2, regimes: ['oligarchy'] },
      { suffix: 'land', weight: 2, regimes: ['republic', 'confederation'] },
      { suffix: 'ia', weight: 1 },
    ],
    regimeTitles: {
      monarchy: ['Colossus Throne', 'Brass Imperium', 'Titan Sovereignty'],
      republic: ['Monolith Assembly', 'Cyclopean Commonwealth', 'Stone-Pillar Forum'],
      oligarchy: ['Obsidian-Forge Lords', 'Bronze-Vault Council', 'Titan Patriciate'],
      theocracy: ['Ziggurat Covenant', 'Sun-Anvil Sanctuary', 'Primordial Altar'],
      magocracy: ['Star-Basalt Conclave', 'Earth-Shaker Circle', 'Brazen Observatory'],
      stratocracy: ['Brazen Legion', 'Colossal Phalanx', 'Thunder-Hammer Host'],
      confederation: ['Monolith League', 'Seven-Pillars Compact', 'Basalt Confederation'],
    },
  },
  {
    id: 'chitin-hive',
    name: 'Chitin Hive-Swarm',
    architecturalStyleHint: 'insectoid-hive',
    words: [
      'kzzak', 'tzik', 'krax', 'zikra', 'chitak', 'skrit',
      'kzarr', 'tzak', 'vexil', 'zorik', 'krik', 'skitz',
      'tzil', 'xikra', 'krazz', 'ziktar', 'chikra', 'skarr',
      'kzzil', 'tzok', 'vrak', 'zilak', 'kzik', 'skritt',
      'chraz', 'tzikra', 'xorak', 'krakz', 'zikri', 'skilak',
      'kztar', 'tzzak', 'vzik', 'zkar', 'chitil', 'krix',
      'skzor', 'tzakil', 'xiktar', 'krask', 'zikzol', 'kzzor',
      'tzirk', 'vskit', 'zorak', 'chask', 'krilak', 'skrik',
      'tzikor', 'xazik', 'kzzit', 'zkrak', 'chakz',
    ],
    minLength: 4,
    maxLength: 10,
    repeatableLetters: 'kzlrt',
    stateSuffixRules: [
      { suffix: 'hive', weight: 4, regimes: ['monarchy', 'theocracy', 'oligarchy'] },
      { suffix: 'swarm', weight: 3, regimes: ['stratocracy', 'confederation'] },
      { suffix: 'spire', weight: 2, regimes: ['magocracy'] },
      { suffix: 'nest', weight: 2, regimes: ['republic'] },
      { suffix: 'ia', weight: 1 },
    ],
    regimeTitles: {
      monarchy: ['Hive-Matriarchy', 'Brood-Swarm', 'Queen-Spire'],
      republic: ['Pheromone Concord', 'Drone Assembly', 'Carapace Commons'],
      oligarchy: ['Chitin-Dominion', 'Caste Synod', 'Mandible Council'],
      theocracy: ['Royal-Jelly Covenant', 'Spire-Hivemind', 'Chrysalis See'],
      magocracy: ['Resonance-Swarm', 'Psychic Brood', 'Arcane Nectary'],
      stratocracy: ['Soldier-Swarm', 'Chitin-Legion', 'Stinger Vanguard'],
      confederation: ['Linked-Colonies', 'Swarm Confederation', 'Nest-Compact'],
    },
  },
  {
    id: 'verdant-flora',
    name: 'Verdant Living-Flora',
    architecturalStyleHint: 'living-flora',
    words: [
      'aloeva', 'briara', 'calysa', 'dahlia', 'elmia', 'floraia',
      'groveia', 'hazelva', 'ilexa', 'jasmina', 'kelpia', 'liana',
      'myrtis', 'nectara', 'orchidia', 'pollena', 'quercus', 'rosalia',
      'silvana', 'thornia', 'ulmia', 'verbena', 'willowra', 'xylema',
      'yarrowa', 'zinnia', 'acacia', 'balsam', 'camellia', 'dewlea',
      'edelvia', 'fernaia', 'gingkoa', 'hedera', 'irisia', 'jabora',
      'kudzuva', 'laurelia', 'magnolia', 'nympha', 'olea', 'petalia',
      'quinoa', 'rhizoma', 'sapling', 'tilia', 'urtica', 'vervain',
      'wisteria', 'yuccaia', 'zelkova', 'silvara', 'verdanth',
    ],
    minLength: 4,
    maxLength: 11,
    repeatableLetters: 'aelmnorst',
    stateSuffixRules: [
      { suffix: 'grove', weight: 4, regimes: ['monarchy', 'theocracy'] },
      { suffix: 'root', weight: 3, regimes: ['republic', 'confederation'] },
      { suffix: 'bloom', weight: 2, regimes: ['magocracy', 'oligarchy'] },
      { suffix: 'thorn', weight: 2, regimes: ['stratocracy'] },
      { suffix: 'ia', weight: 2 },
    ],
    regimeTitles: {
      monarchy: ['Sylvan Canopy', 'Heartwood Crown', 'Arch-Grove'],
      republic: ['Root-Commune', 'Mycelial Commons', 'Pollen Assembly'],
      oligarchy: ['Elder-Bough Council', 'Seed-Keeper Circle', 'Spore Directorate'],
      theocracy: ['Grove-Synod', 'World-Root Covenant', 'Sacred Bloom'],
      magocracy: ['Chloromancer Conclave', 'Sap-Weave Circle', 'Verdant Conservatory'],
      stratocracy: ['Thorn-Host', 'Bramble Vanguard', 'Bark-Warden March'],
      confederation: ['Intertwined Groves', 'Canopy Compact', 'Mycelial League'],
    },
  },
];

export const DEFAULT_NAMEBASES: readonly Namebase[] = [...DEFAULT_NAMEBASES_1, ...DEFAULT_NAMEBASES_2, ...DEFAULT_NAMEBASES_3, ...DEFAULT_NAMEBASES_4, ...DEFAULT_NAMEBASES_5, ...DEFAULT_NAMEBASES_6, ...DEFAULT_NAMEBASES_7];

/** Alias for {@link DEFAULT_NAMEBASES} preserving backward-compatible naming. */
export const BUILT_IN_NAMEBASES: readonly Namebase[] = DEFAULT_NAMEBASES;

/** Deep-clones a single {@link Namebase} so user edits never mutate built-in constants. */
export function cloneNamebase(base: Namebase): Namebase {
  const clonedTitles: Partial<Record<PolityRegime, string[]>> = {};
  for (const [regime, titles] of Object.entries(base.regimeTitles) as Array<
    [PolityRegime, string[] | undefined]
  >) {
    if (titles) {
      clonedTitles[regime] = [...titles];
    }
  }

  return {
    id: base.id,
    name: base.name,
    ...(base.architecturalStyleHint !== undefined
      ? { architecturalStyleHint: base.architecturalStyleHint }
      : {}),
    words: [...base.words],
    minLength: base.minLength,
    maxLength: base.maxLength,
    repeatableLetters: base.repeatableLetters,
    stateSuffixRules: base.stateSuffixRules.map(
      (rule): StateSuffixRule => ({
        suffix: rule.suffix,
        ...(rule.weight !== undefined ? { weight: rule.weight } : {}),
        ...(rule.regimes !== undefined ? { regimes: [...rule.regimes] } : {}),
      }),
    ),
    regimeTitles: clonedTitles,
    ...(base.pinned !== undefined ? { pinned: base.pinned } : {}),
  };
}

/**
 * Returns the built-in {@link Namebase} matching `id`, falling back safely to the first entry.
 */
export function getBuiltInNamebase(id: string): Namebase {
  const match = DEFAULT_NAMEBASES.find((nb) => nb.id === id);
  return match ?? DEFAULT_NAMEBASES[0]!;
}

/**
 * Returns deep-cloned copies of all built-in namebases so user edits never mutate module constants.
 */
export function cloneBuiltInNamebases(): Namebase[] {
  return DEFAULT_NAMEBASES.map(cloneNamebase);
}

/**
 * Returns all built-in namebases matching a given {@link ArchitecturalStyle} (always >= 1).
 */
export function getNamebasesForStyle(style: ArchitecturalStyle): readonly Namebase[] {
  const matches = DEFAULT_NAMEBASES.filter((nb) => nb.architecturalStyleHint === style);
  return matches.length > 0 ? matches : [DEFAULT_NAMEBASES[0]!];
}
