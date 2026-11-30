// `ANIMISM_SPIRIT_SPHERES`, `VENERATION_ANCESTOR_SPHERES`, `PATRON_ARCHETYPES`, `DISCIPLINE_MASTER_EPITHETS`, `DISCIPLINE_SPHERES`, `COMMUNION_ASPECTS` and what goes with them.
export const ANIMISM_SPIRIT_SPHERES: readonly {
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

export const VENERATION_ANCESTOR_SPHERES: readonly { sphere: string; epithets: readonly string[] }[] = [
  { sphere: 'First Founders', epithets: ['First of the Hearth', 'Founder of the Line', 'Bearer of the Old Oath'] },
  { sphere: 'Law & Memory', epithets: ['Keeper of the Ledger', 'Voice of the Elders', 'Witness of Covenants'] },
  { sphere: 'Craft & Heritage', epithets: ['Master of the First Loom', 'Shaper of the Old Bronze', 'Guide of Apprentices'] },
  { sphere: 'Valor & Shield', epithets: ['Warden of the March', 'Shield of the Kin', 'Bearer of the Banner'] },
  { sphere: 'Voyage & Return', epithets: ['Guide of the Diaspora', 'Lantern of the Road Home', 'Navigator of the Forebears'] },
];

export const PATRON_ARCHETYPES: readonly { epithet: string; sphere: string; coastal?: boolean; highland?: boolean }[] = [
  { epithet: 'The Slumbering Leviathan', sphere: 'Tides & Deep Oaths', coastal: true },
  { epithet: 'The Crowned Wyrm', sphere: 'Flame & Tribute', highland: true },
  { epithet: 'The Undying Sovereign', sphere: 'Throne & Eternal Law' },
  { epithet: 'The Bound Titan', sphere: 'Stone & Endurance', highland: true },
  { epithet: 'The Amber Colossus', sphere: 'Dominion & Fate' },
  { epithet: 'The Tide-Crowned Oracle', sphere: 'Seas & Prophecy', coastal: true },
  { epithet: 'The First Ascendant', sphere: 'Power & Pilgrimage' },
];

export const DISCIPLINE_MASTER_EPITHETS = [
  'The First Awakened',
  'Keeper of the Quiet Axis',
  'Walker of the Seven Steps',
  'Founder of the Inner Lamp',
  'Master of the Still Meridian',
] as const;

export const DISCIPLINE_SPHERES = [
  'Stillness & Ascent',
  'Breath & Discipline',
  'Insight & Balance',
  'The Unbroken Path',
  'Inner Flame & Clarity',
] as const;

export const COMMUNION_ASPECTS: readonly { epithet: string; sphere: string }[] = [
  { epithet: 'The First Harmony', sphere: 'Shared Mind & Consensus' },
  { epithet: 'The Linking Thread', sphere: 'Echo & Bond' },
  { epithet: 'The Still Resonance', sphere: 'Memory & Concord' },
  { epithet: 'The Listening Weave', sphere: 'Unity & Vigilance' },
];

export const MYSTERY_COVENANTS: readonly { epithet: string; sphere: string }[] = [
  { epithet: 'Keeper of the Seventh Debt', sphere: 'Secrets & Bargains' },
  { epithet: 'The Veiled Witness', sphere: 'Hidden Oaths & Night' },
  { epithet: 'Warden of the Closed Door', sphere: 'Riddles & Passage' },
  { epithet: 'The Salt-Ledger', sphere: 'Contracts & Shadows' },
  { epithet: 'The Pale Hour', sphere: 'Time & Forbidden Lore' },
];
