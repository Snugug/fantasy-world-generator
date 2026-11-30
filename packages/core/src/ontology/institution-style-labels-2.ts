// `formatDefaultInstitutionKind`, `resolveInstitutionLabel`, `SettlementTerrainFeature`, `INSTITUTION_STYLE_LABELS_2`, `INSTITUTION_STYLE_LABELS`, `PLAIN_DEFAULT_INSTITUTION_LABELS`.
import type { InstitutionKind, InstitutionScale } from './compute-settlement-tech-level.js';
import type { ArchitecturalStyle } from './historical-architectural-styles.js';
import { INSTITUTION_STYLE_LABELS_1 } from './institution-style-labels-1.js';
import { SACRED_LABELS } from './resolve-style-default-wall-topology.js';

const INSTITUTION_STYLE_LABELS_2 = {
  mill: {
    'greco-roman': 'Grain Mill',
    'medieval-european': 'Flour Mill',
    'norse-scandinavian': 'Grain Mill',
    'eastern-slavic': 'Flour Mill',
    'islamic-persianate': 'Grain Mill',
    'egyptian-mesopotamian': 'Grain Mill',
    'south-asian': 'Flour Mill',
    'southeast-asian': 'Rice Mill',
    'east-asian': 'Grain Mill',
    'west-african': 'Grain Mill',
    'central-mexican': 'Maize Mill',
    andean: 'Grain Mill',
    'hillside-burrow': 'Flour Mill',
    'subterranean-hold': 'Stamp Mill',
    'clockwork-automaton': 'Geared Mill',
  },
  bakery: {
    'greco-roman': 'Pistrinum Bakery',
    'medieval-european': 'Bakery',
    'norse-scandinavian': 'Bakery',
    'eastern-slavic': 'Pech Bakery',
    'islamic-persianate': 'Tannur Bakery',
    'egyptian-mesopotamian': 'Bakery',
    'south-asian': 'Tandoor Bakery',
    'east-asian': 'Bun Bakery',
    'west-african': 'Bakery',
    'central-mexican': 'Tortilla Bakery',
    puebloan: 'Horno Bakery',
    'hillside-burrow': 'Shire Bakery',
  },
  brewery: {
    'greco-roman': 'Winery',
    'medieval-european': 'Brewery',
    'norse-scandinavian': 'Meadery',
    'eastern-slavic': 'Kvass Brewery',
    'islamic-persianate': 'Coffee Roastery',
    'egyptian-mesopotamian': 'Barley Brewery',
    'south-asian': 'Brewery',
    'southeast-asian': 'Rice-Wine Brewery',
    'east-asian': 'Sake Brewery',
    nomadic: 'Koumiss Brewery',
    'west-african': 'Millet Brewery',
    'east-southern-african': 'Sorghum Brewery',
    'central-mexican': 'Pulque Brewery',
    maya: 'Balché Brewery',
    andean: 'Chicha Brewery',
    polynesian: 'Kava House',
    'hillside-burrow': 'Cider Press',
    'subterranean-hold': 'Ale Brewery',
    'living-flora': 'Nectar Brewery',
  },
  smithy: {
    'greco-roman': 'Blacksmith',
    'medieval-european': 'Blacksmith',
    'norse-scandinavian': 'Blacksmith',
    'eastern-slavic': 'Kuznitsa Blacksmith',
    'islamic-persianate': 'Steel Blacksmith',
    'south-asian': 'Wootz Blacksmith',
    'east-asian': 'Tatara Foundry',
    'west-african': 'Iron Blacksmith',
    'east-southern-african': 'Iron Blacksmith',
    andean: 'Bronze Blacksmith',
    'subterranean-hold': 'Deep Forge',
    'clockwork-automaton': 'Precision Foundry',
  },
  tannery: {
    'greco-roman': 'Tannery',
    'medieval-european': 'Tannery',
    'norse-scandinavian': 'Tannery',
    'eastern-slavic': 'Kozhevenny Tannery',
    'islamic-persianate': 'Chouara Tannery',
    'egyptian-mesopotamian': 'Tannery',
    'south-asian': 'Tannery',
    'east-asian': 'Lacquer Workshop',
    nomadic: 'Saddle Maker',
    'west-african': 'Tannery',
    'hillside-burrow': 'Tannery',
  },
  kiln: {
    'greco-roman': 'Amphora Pottery',
    'medieval-european': 'Pottery Kilns',
    'norse-scandinavian': 'Pottery Kilns',
    'eastern-slavic': 'Goncharnaya Pottery',
    'islamic-persianate': 'Tile Kilns',
    'egyptian-mesopotamian': 'Faience Pottery',
    'south-asian': 'Terracotta Pottery',
    'southeast-asian': 'Stoneware Pottery',
    'east-asian': 'Dragon Kiln Pottery',
    'west-african': 'Pottery Kilns',
    puebloan: 'Pottery Kilns',
    'central-mexican': 'Ceramic Pottery',
    andean: 'Ceramic Pottery',
    'subterranean-hold': 'Brick Kilns',
    'clockwork-automaton': 'Ceramic Kilns',
  },
  distillery: {
    'greco-roman': 'Cordial Distillery',
    'medieval-european': 'Distillery',
    'norse-scandinavian': 'Aquavit Distillery',
    'eastern-slavic': 'Vinokurnya Distillery',
    'islamic-persianate': 'Rosewater Distillery',
    'south-asian': 'Arrack Distillery',
    'southeast-asian': 'Rice-Spirit Distillery',
    'east-asian': 'Baijiu Distillery',
    'central-mexican': 'Agave Distillery',
    andean: 'Pisco Distillery',
    'hillside-burrow': 'Brandy Distillery',
    'subterranean-hold': 'Distillery',
  },
  carpenter: {
    'greco-roman': 'Carpenter',
    'medieval-european': 'Carpenter',
    'norse-scandinavian': 'Carpenter',
    'eastern-slavic': 'Plotnitskaya Carpenter',
    'islamic-persianate': 'Najjar Carpenter',
    'egyptian-mesopotamian': 'Furniture Maker',
    'south-asian': 'Woodcarver',
    'southeast-asian': 'Teak Carpenter',
    'east-asian': 'Master Carpenter',
    'west-african': 'Woodcarver',
    'hillside-burrow': 'Furniture Maker',
    'sylvan-canopy': 'Woodshaper',
    'clockwork-automaton': 'Chassis Carpenter',
  },
  tailor: {
    'greco-roman': 'Tailor',
    'medieval-european': 'Tailor',
    'norse-scandinavian': 'Tailor',
    'eastern-slavic': 'Portnoy Tailor',
    'islamic-persianate': 'Silk Tailor',
    'egyptian-mesopotamian': 'Linen Tailor',
    'south-asian': 'Weavers Tailor',
    'southeast-asian': 'Silk Tailor',
    'east-asian': 'Brocade Tailor',
    'west-african': 'Cloth Tailor',
    'central-mexican': 'Cotton Tailor',
    andean: 'Andean Tailor',
    'hillside-burrow': 'Woollen Tailor',
  },
  jeweler: {
    'greco-roman': 'Jeweler',
    'medieval-european': 'Jeweler',
    'norse-scandinavian': 'Silversmith Jeweler',
    'eastern-slavic': 'Zolotar Jeweler',
    'islamic-persianate': 'Gem Jeweler',
    'egyptian-mesopotamian': 'Goldsmith Jeweler',
    'south-asian': 'Gem Jeweler',
    'southeast-asian': 'Goldsmith Jeweler',
    'east-asian': 'Jade Jeweler',
    'west-african': 'Goldsmith Jeweler',
    'central-mexican': 'Lapidary Jeweler',
    andean: 'Goldsmith Jeweler',
    'subterranean-hold': 'Master Jeweler',
  },
  'general-store': {
    'greco-roman': 'General Store',
    'medieval-european': 'General Store',
    'norse-scandinavian': 'Trading Post',
    'eastern-slavic': 'Lavka General Store',
    'islamic-persianate': 'Attar General Store',
    'egyptian-mesopotamian': 'General Store',
    'south-asian': 'Kirana General Store',
    'southeast-asian': 'General Store',
    'east-asian': 'General Store',
    'west-african': 'General Store',
    'hillside-burrow': 'Village General Store',
    'clockwork-automaton': 'Supply Store',
  },
  glassworks: {
    'greco-roman': 'Glassworks',
    'medieval-european': 'Glassworks',
    'eastern-slavic': 'Stekolnaya Glassworks',
    'islamic-persianate': 'Enamel Glassworks',
    'egyptian-mesopotamian': 'Glassworks',
    'south-asian': 'Glassworks',
    'east-asian': 'Liuli Glassworks',
    'subterranean-hold': 'Crystal Glassworks',
    'clockwork-automaton': 'Lens Glassworks',
  },
  stonemason: {
    'greco-roman': 'Marble Stonemason',
    'medieval-european': 'Stonemason',
    'eastern-slavic': 'Kamenshchik Stonemason',
    'islamic-persianate': 'Stonecarver Stonemason',
    'egyptian-mesopotamian': 'Stonemason',
    'south-asian': 'Shilpi Stonemason',
    'east-asian': 'Stonecarver Stonemason',
    andean: 'Ashlar Stonemason',
    'subterranean-hold': 'Master Stonemason',
  },
  'paper-mill': {
    'greco-roman': 'Parchment Mill',
    'medieval-european': 'Paper Mill',
    'norse-scandinavian': 'Paper Mill',
    'eastern-slavic': 'Paper Mill',
    'islamic-persianate': 'Paper Mill',
    'egyptian-mesopotamian': 'Papyrus Mill',
    'south-asian': 'Paper Mill',
    'southeast-asian': 'Paper Mill',
    'east-asian': 'Washi Paper Mill',
    'central-mexican': 'Amate Paper Mill',
    'hillside-burrow': 'Paper Mill',
    'clockwork-automaton': 'Paper Mill',
  },
  manufactory: {
    'greco-roman': 'Workshop Factory',
    'medieval-european': 'Factory',
    'norse-scandinavian': 'Ironworks',
    'eastern-slavic': 'Factory',
    'islamic-persianate': 'Craft Factory',
    'east-asian': 'Imperial Factory',
    'subterranean-hold': 'Deep Ironworks',
    'clockwork-automaton': 'Clockwork Factory',
  },
  scriptorium: {
    'greco-roman': 'Scribe Hall',
    'medieval-european': 'Printing House',
    'norse-scandinavian': 'Scribe Hall',
    'eastern-slavic': 'Printing House',
    'islamic-persianate': 'Bookmaker Hall',
    'egyptian-mesopotamian': 'Scribe Hall',
    'south-asian': 'Scribe Hall',
    'southeast-asian': 'Scribe Hall',
    'east-asian': 'Printing House',
    'west-african': 'Scribe Hall',
    'central-mexican': 'Scribe Hall',
    maya: 'Scribe Hall',
    'clockwork-automaton': 'Printing House',
  },
} satisfies Partial<Partial<Record<InstitutionKind, Partial<Record<ArchitecturalStyle, string>>>>>;

const INSTITUTION_STYLE_LABELS: Partial<Record<InstitutionKind, Partial<Record<ArchitecturalStyle, string>>>> = { ...INSTITUTION_STYLE_LABELS_1, ...INSTITUTION_STYLE_LABELS_2 };

const PLAIN_DEFAULT_INSTITUTION_LABELS: Partial<Record<InstitutionKind, string>> = {
  manufactory: 'Factory',
  scriptorium: 'Printing House',
};

function formatDefaultInstitutionKind(kind: InstitutionKind): string {
  const plain = PLAIN_DEFAULT_INSTITUTION_LABELS[kind];
  if (plain) return plain;
  return kind
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/** Resolves a canonical InstitutionKind to a culture- and scale-appropriate label. */
export function resolveInstitutionLabel(
  kind: InstitutionKind,
  style: ArchitecturalStyle,
  scale: InstitutionScale = 'standard',
): string {
  if (kind === 'shrine' || kind === 'temple') {
    const triad = SACRED_LABELS[style];
    if (kind === 'shrine') {
      return scale === 'minor' ? triad[0] : triad[1];
    }
    return scale === 'major' || scale === 'monumental' ? triad[2] : triad[1];
  }
  if (kind === 'rail-station' && scale === 'monumental') {
    return 'Central Station';
  }
  const byStyle = INSTITUTION_STYLE_LABELS[kind]?.[style];
  return byStyle ?? formatDefaultInstitutionKind(kind);
}

export type SettlementTerrainFeature =
  | 'bluffs'
  | 'river-crossing'
  | 'canals'
  | 'island'
  | 'harbor';
