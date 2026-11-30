import {
  BIOMES,
  createPrng,
  deriveSeed,
  PIN_RURAL_LAND_USE,
  RURAL_LAND_USE_CODE,
  ruralSiteCategoryOf,
  type AgrarianRegime,
  type ArchitecturalStyle,
  type Biome,
  type Culture,
  type Namebase,
  type Route,
  type RuralSite,
  type RuralSiteKind,
  type Settlement,
  type TradeGood,
  type WorldState,
} from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detAtan2, detCos, detSin } from './det-math.js';
import { MinHeap } from './min-heap.js';
import { generateBurgName } from './naming.js';
import { smoothSingleRoadChainCoords } from './road-graph.js';

const SALT_BIOMES: ReadonlySet<Biome> = new Set(['desert', 'mediterranean-scrub', 'savanna']);
const FOREST_BIOMES: ReadonlySet<Biome> = new Set([
  'boreal-forest',
  'temperate-rainforest',
  'temperate-deciduous-forest',
  'tropical-seasonal-forest',
  'tropical-rainforest',
]);

/**
 * Resolves the historically and environmentally grounded field/agrarian morphology for a site
 * based on architectural tradition, biome, precipitation, river runoff, and local hillslope.
 */
export function resolveAgrarianRegime(
  style: ArchitecturalStyle,
  biome: Biome,
  precipMm: number,
  runoffFlux: number,
  slopeGrade: number,
): AgrarianRegime {
  if (biome === 'wetland' || style === 'central-mexican') {
    if (biome === 'wetland' || runoffFlux >= 14) return 'chinampa-beds';
  }
  if (
    (style === 'east-asian' ||
      style === 'southeast-asian' ||
      style === 'south-asian' ||
      style === 'naga-amphibious') &&
    (precipMm >= 950 || runoffFlux >= 10)
  ) {
    return slopeGrade >= 0.04 ? 'hillside-terrace' : 'rice-paddy';
  }
  if (
    style === 'andean' ||
    style === 'puebloan' ||
    style === 'xianxia-celestial' ||
    style === 'subterranean-hold' ||
    slopeGrade >= 0.036
  ) {
    return 'hillside-terrace';
  }
  if (
    style === 'egyptian-mesopotamian' ||
    style === 'islamic-persianate' ||
    (biome === 'desert' && runoffFlux >= 4)
  ) {
    return 'irrigated-basin';
  }
  if (style === 'nomadic' || biome === 'tundra') {
    return 'pastoral-steppe';
  }
  if (
    style === 'maya' ||
    style === 'west-african' ||
    style === 'mississippian' ||
    style === 'polynesian' ||
    style === 'sylvan-canopy' ||
    style === 'living-flora'
  ) {
    return 'agroforestry-milpa';
  }
  if (style === 'greco-roman' || style === 'east-asian' || style === 'clockwork-automaton') {
    return 'centuriated-grid';
  }
  if (style === 'hillside-burrow' || biome === 'temperate-rainforest') {
    return 'bocage-paddocks';
  }
  return 'open-field-strips';
}

export interface MineDepositInfo {
  specialty: string;
  mineTitle: string;
  goods: TradeGood[];
  isGem: boolean;
  suffixes: readonly string[];
}

/**
 * Resolves a historically and geologically grounded ore, coal, or gemstone deposit
 * shared across countryside mines and peri-urban mining districts.
 */
export function resolveMineDeposit(
  style: ArchitecturalStyle,
  biome: Biome,
  elev: number,
  tempC: number,
  seismic: number,
  hasTectonics: boolean,
  onCoast: boolean,
  roll: number,
): MineDepositInfo {
  const gemThreshold = seismic >= 95 || elev >= 1100 ? 0.46 : hasTectonics ? 0.40 : 0.32;
  if (roll < gemThreshold) {
    const g = roll / Math.max(0.01, gemThreshold);
    if (
      (style === 'norse-scandinavian' || style === 'eastern-slavic' || biome === 'boreal-forest') &&
      (onCoast || tempC < 9.5) &&
      g < 0.22
    ) {
      return g < 0.14
        ? { specialty: 'Amber', mineTitle: 'Amber Mine', goods: ['gems'], isGem: true, suffixes: ['Amber Pits', 'Amber Mine'] }
        : { specialty: 'Malachite', mineTitle: 'Malachite Mine', goods: ['gems'], isGem: true, suffixes: ['Malachite Mine', 'Malachite Pits'] };
    }
    if (biome === 'desert' || style === 'puebloan' || style === 'islamic-persianate') {
      if (g < 0.24) {
        return { specialty: 'Turquoise', mineTitle: 'Turquoise Mine', goods: ['gems'], isGem: true, suffixes: ['Turquoise Mine', 'Turquoise Pits'] };
      }
      if (g < 0.46) {
        return { specialty: 'Lapis Lazuli', mineTitle: 'Lapis Lazuli Mine', goods: ['gems'], isGem: true, suffixes: ['Lapis Mine', 'Lapis Pits'] };
      }
      if (g < 0.64) {
        return { specialty: 'Carnelian', mineTitle: 'Carnelian Mine', goods: ['gems'], isGem: true, suffixes: ['Carnelian Mine', 'Carnelian Pits'] };
      }
      if (g < 0.80) {
        return { specialty: 'Peridot', mineTitle: 'Peridot Mine', goods: ['gems'], isGem: true, suffixes: ['Peridot Mine', 'Peridot Pits'] };
      }
      if (g < 0.90) {
        return { specialty: 'Onyx', mineTitle: 'Onyx Mine', goods: ['gems'], isGem: true, suffixes: ['Onyx Mine', 'Onyx Pits'] };
      }
      return { specialty: 'Diamond', mineTitle: 'Diamond Mine', goods: ['gems'], isGem: true, suffixes: ['Diamond Mine', 'Diamond Pipe'] };
    }
    if (style === 'east-asian' || style === 'southeast-asian' || style === 'maya' || style === 'central-mexican') {
      if (g < 0.28) {
        return { specialty: 'Jade', mineTitle: 'Jade Mine', goods: ['gems'], isGem: true, suffixes: ['Jade Mine', 'Jade Quarry'] };
      }
      if (g < 0.44 && (seismic >= 80 || style === 'maya' || style === 'central-mexican')) {
        return { specialty: 'Obsidian', mineTitle: 'Obsidian Mine', goods: ['gems', 'stone'], isGem: true, suffixes: ['Obsidian Mine', 'Obsidian Pits'] };
      }
      if (g < 0.56) {
        return { specialty: 'Diamond', mineTitle: 'Diamond Mine', goods: ['gems'], isGem: true, suffixes: ['Diamond Mine', 'Diamond Pipe'] };
      }
      if (g < 0.68) {
        return { specialty: 'Ruby', mineTitle: 'Ruby Mine', goods: ['gems'], isGem: true, suffixes: ['Ruby Mine', 'Ruby Pits'] };
      }
      if (g < 0.80) {
        return { specialty: 'Sapphire', mineTitle: 'Sapphire Mine', goods: ['gems'], isGem: true, suffixes: ['Sapphire Mine', 'Sapphire Pits'] };
      }
      if (g < 0.90) {
        return { specialty: 'Tourmaline', mineTitle: 'Tourmaline Mine', goods: ['gems'], isGem: true, suffixes: ['Tourmaline Mine', 'Tourmaline Pits'] };
      }
      return { specialty: 'Emerald', mineTitle: 'Emerald Mine', goods: ['gems'], isGem: true, suffixes: ['Emerald Mine', 'Emerald Pits'] };
    }
    if (
      biome === 'tropical-rainforest' ||
      biome === 'tropical-seasonal-forest' ||
      biome === 'savanna' ||
      style === 'south-asian' ||
      style === 'west-african' ||
      style === 'east-southern-african'
    ) {
      if (g < 0.24) {
        return { specialty: 'Diamond', mineTitle: 'Diamond Mine', goods: ['gems'], isGem: true, suffixes: ['Diamond Mine', 'Diamond Pipe'] };
      }
      if (g < 0.42) {
        return { specialty: 'Ruby', mineTitle: 'Ruby Mine', goods: ['gems'], isGem: true, suffixes: ['Ruby Mine', 'Ruby Pits'] };
      }
      if (g < 0.60) {
        return { specialty: 'Sapphire', mineTitle: 'Sapphire Mine', goods: ['gems'], isGem: true, suffixes: ['Sapphire Mine', 'Sapphire Pits'] };
      }
      if (g < 0.74) {
        return { specialty: 'Emerald', mineTitle: 'Emerald Mine', goods: ['gems'], isGem: true, suffixes: ['Emerald Mine', 'Emerald Pits'] };
      }
      if (g < 0.84) {
        return { specialty: 'Moonstone', mineTitle: 'Moonstone Mine', goods: ['gems'], isGem: true, suffixes: ['Moonstone Mine', 'Moonstone Pits'] };
      }
      if (g < 0.92) {
        return { specialty: 'Opal', mineTitle: 'Opal Mine', goods: ['gems'], isGem: true, suffixes: ['Opal Mine', 'Opal Pits'] };
      }
      return { specialty: 'Topaz', mineTitle: 'Topaz Mine', goods: ['gems'], isGem: true, suffixes: ['Topaz Mine', 'Topaz Pits'] };
    }
    // General tectonic / highland / temperate gem veins (full historical roster including Turquoise, Sapphire, Opal, etc.)
    if (g < 0.14) {
      return { specialty: 'Diamond', mineTitle: 'Diamond Mine', goods: ['gems'], isGem: true, suffixes: ['Diamond Mine', 'Diamond Pipe'] };
    }
    if (g < 0.26) {
      return { specialty: 'Sapphire', mineTitle: 'Sapphire Mine', goods: ['gems'], isGem: true, suffixes: ['Sapphire Mine', 'Sapphire Pits'] };
    }
    if (g < 0.36) {
      return { specialty: 'Ruby', mineTitle: 'Ruby Mine', goods: ['gems'], isGem: true, suffixes: ['Ruby Mine', 'Ruby Pits'] };
    }
    if (g < 0.46) {
      return { specialty: 'Turquoise', mineTitle: 'Turquoise Mine', goods: ['gems'], isGem: true, suffixes: ['Turquoise Mine', 'Turquoise Pits'] };
    }
    if (g < 0.56) {
      return { specialty: 'Emerald', mineTitle: 'Emerald Mine', goods: ['gems'], isGem: true, suffixes: ['Emerald Mine', 'Emerald Pits'] };
    }
    if (g < 0.64) {
      return { specialty: 'Opal', mineTitle: 'Opal Mine', goods: ['gems'], isGem: true, suffixes: ['Opal Mine', 'Opal Pits'] };
    }
    if (g < 0.72) {
      return { specialty: 'Jade', mineTitle: 'Jade Mine', goods: ['gems'], isGem: true, suffixes: ['Jade Mine', 'Jade Pits'] };
    }
    if (g < 0.78) {
      return { specialty: 'Topaz', mineTitle: 'Topaz Mine', goods: ['gems'], isGem: true, suffixes: ['Topaz Mine', 'Topaz Pits'] };
    }
    if (g < 0.84) {
      return { specialty: 'Aquamarine', mineTitle: 'Aquamarine Mine', goods: ['gems'], isGem: true, suffixes: ['Aquamarine Mine', 'Aquamarine Pits'] };
    }
    if (g < 0.89) {
      return { specialty: 'Amethyst', mineTitle: 'Amethyst Mine', goods: ['gems'], isGem: true, suffixes: ['Amethyst Mine', 'Amethyst Pits'] };
    }
    if (g < 0.93) {
      return { specialty: 'Garnet', mineTitle: 'Garnet Mine', goods: ['gems'], isGem: true, suffixes: ['Garnet Mine', 'Garnet Pits'] };
    }
    if (g < 0.97) {
      return { specialty: 'Malachite', mineTitle: 'Malachite Mine', goods: ['gems'], isGem: true, suffixes: ['Malachite Mine', 'Malachite Pits'] };
    }
    return seismic >= 90
      ? { specialty: 'Obsidian', mineTitle: 'Obsidian Mine', goods: ['gems', 'stone'], isGem: true, suffixes: ['Obsidian Mine', 'Obsidian Pits'] }
      : { specialty: 'Lapis Lazuli', mineTitle: 'Lapis Lazuli Mine', goods: ['gems'], isGem: true, suffixes: ['Lapis Mine', 'Lapis Pits'] };
  }

  // Metals, alloys, and fuel seams (balanced single-deposit mines; ~2-5 gold mines across a continent)
  const m = (roll - gemThreshold) / Math.max(0.01, 1 - gemThreshold);
  if (((hasTectonics || elev >= 850) && m < 0.19) || m < 0.09) {
    return { specialty: 'Gold Ore', mineTitle: 'Gold Mine', goods: ['ore'], isGem: false, suffixes: ['Gold Mine', 'Gold Lode'] };
  }
  if ((hasTectonics || elev >= 850) && m < 0.34) {
    return { specialty: 'Silver Ore', mineTitle: 'Silver Mine', goods: ['ore'], isGem: false, suffixes: ['Silver Mine', 'Silver Lode'] };
  }
  if (m < 0.46) {
    return { specialty: 'Copper Ore', mineTitle: 'Copper Mine', goods: ['ore'], isGem: false, suffixes: ['Copper Mine', 'Copper Pits'] };
  }
  if (m < 0.56) {
    return { specialty: 'Tin Ore', mineTitle: 'Tin Mine', goods: ['ore'], isGem: false, suffixes: ['Tin Mine', 'Tin Pits'] };
  }
  if (elev < 980 && m < 0.70) {
    return { specialty: 'Coal', mineTitle: 'Coal Mine', goods: ['ore'], isGem: false, suffixes: ['Coal Mine', 'Coal Pits'] };
  }
  if (m < 0.79) {
    return { specialty: 'Lead Ore', mineTitle: 'Lead Mine', goods: ['ore'], isGem: false, suffixes: ['Lead Mine', 'Lead Pits'] };
  }
  if (seismic >= 105 && m < 0.85) {
    return { specialty: 'Cinnabar', mineTitle: 'Cinnabar Mine', goods: ['ore'], isGem: false, suffixes: ['Cinnabar Mine', 'Cinnabar Pits'] };
  }
  return { specialty: 'Iron Ore', mineTitle: 'Iron Mine', goods: ['ore'], isGem: false, suffixes: ['Iron Mine', 'Iron Pits'] };
}

interface SiteDescriptor {
  specialty: string;
  technique: string;
  goods: TradeGood[];
  suffixes: readonly string[];
}

function describeRuralSite(
  kind: RuralSiteKind,
  regime: AgrarianRegime,
  biome: Biome,
  style: ArchitecturalStyle,
  elev: number,
  tempC: number,
  seismic: number,
  onCoast: boolean,
  hasTectonics: boolean,
  roll: number,
): SiteDescriptor {
  switch (kind) {
    case 'farmstead': {
      if (regime === 'rice-paddy') {
        return {
          specialty: 'Wet Rice',
          technique: 'Bunded monsoon paddy basins',
          goods: ['grain'],
          suffixes: ['Paddies', 'Rice Terraces', 'Basin'],
        };
      }
      if (regime === 'chinampa-beds') {
        return {
          specialty: 'Maize',
          technique: 'Canal-laced raised chinampa beds',
          goods: ['grain'],
          suffixes: ['Chinampas', 'Causeway', 'Beds'],
        };
      }
      if (regime === 'hillside-terrace') {
        return {
          specialty: style === 'andean' ? (roll < 0.55 ? 'Potatoes' : 'Quinoa') : roll < 0.55 ? 'Barley' : 'Rye',
          technique: style === 'andean' ? 'Stone-revetted highland andenes' : 'Contour hillside stone terraces',
          goods: ['grain'],
          suffixes: ['Terraces', 'Hill Farm'],
        };
      }
      if (regime === 'irrigated-basin') {
        return {
          specialty: roll < 0.58 ? 'Emmer Wheat' : 'Barley',
          technique: style === 'islamic-persianate' ? 'Qanat-fed irrigated basins' : 'Floodplain canal basins',
          goods: ['grain'],
          suffixes: ['Farm', 'Basin Farm', 'Estate'],
        };
      }
      if (regime === 'agroforestry-milpa') {
        return {
          specialty: tempC >= 20 ? (roll < 0.55 ? 'Cassava' : 'Yams') : 'Maize',
          technique: 'Forest-garden milpa agroforestry',
          goods: ['grain'],
          suffixes: ['Farm', 'Clearings'],
        };
      }
      if (regime === 'centuriated-grid') {
        return {
          specialty: roll < 0.62 ? 'Durum Wheat' : 'Spelt',
          technique: 'Surveyed centuriated estates',
          goods: ['grain'],
          suffixes: ['Villa', 'Farm', 'Estate'],
        };
      }
      if (regime === 'bocage-paddocks') {
        return {
          specialty: roll < 0.5 ? 'Oats' : 'Rye',
          technique: 'Hedged bocage enclosures',
          goods: ['grain'],
          suffixes: ['Farm', 'Farmstead'],
        };
      }
      return {
        specialty: tempC < 10 ? (roll < 0.55 ? 'Rye' : 'Barley') : roll < 0.55 ? 'Wheat' : 'Barley',
        technique: 'Open-field ox-plough strips',
        goods: ['grain'],
        suffixes: ['Farm', 'Farmstead'],
      };
    }

    case 'orchard-estate': {
      if (biome === 'desert') {
        const isDate = roll < 0.62;
        return {
          specialty: isDate ? 'Dates' : 'Pomegranates',
          technique: 'Multi-tier shaded oasis grove',
          goods: ['fruit'],
          suffixes: isDate ? ['Palm Oasis', 'Date Grove'] : ['Pomegranate Grove', 'Oasis Gardens'],
        };
      }
      if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest') {
        if (roll < 0.38) {
          return { specialty: 'Black Pepper', technique: 'Understory tropical spice plantation', goods: ['spices'], suffixes: ['Spice Estate', 'Pepper Groves'] };
        }
        if (roll < 0.68) {
          return { specialty: 'Cacao', technique: 'Shade-canopy cacao plantation', goods: ['spices'], suffixes: ['Cacao Estate', 'Plantation'] };
        }
        return { specialty: 'Citrus Fruit', technique: 'Irrigated tropical citrus orchard', goods: ['fruit'], suffixes: ['Citrus Groves', 'Orchards'] };
      }
      if (
        (style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') &&
        elev >= 260
      ) {
        const isTea = roll < 0.65;
        return {
          specialty: isTea ? 'Highland Tea' : 'Mulberry Silk',
          technique: isTea ? 'Contoured hillside tea terraces' : 'Terraced mulberry silk-grove',
          goods: isTea ? ['spices'] : ['textiles'],
          suffixes: isTea ? ['Tea Terraces', 'Tea Estate'] : ['Mulberry Grove', 'Silk Estate'],
        };
      }
      if (biome === 'mediterranean-scrub' || style === 'greco-roman' || style === 'islamic-persianate') {
        const olive = roll < 0.52;
        return {
          specialty: olive ? 'Olive Oil' : 'Wine Grapes',
          technique: olive ? 'Dry-farmed terraced olive grove and press' : 'Hillside stone-walled vineyard',
          goods: olive ? ['olive-oil'] : ['wine'],
          suffixes: olive ? ['Olive Groves', 'Olive Press'] : ['Vineyards', 'Cellars'],
        };
      }
      const wine = tempC >= 10.5 && roll < 0.44;
      return {
        specialty: wine ? 'Wine Grapes' : 'Cider Apples',
        technique: wine ? 'Trellised hillside vineyard' : 'Traditional apple orchard and press',
        goods: wine ? ['wine'] : ['cider'],
        suffixes: wine ? ['Vineyards', 'Cellars'] : ['Apple Orchards', 'Cider Orchard'],
      };
    }

    case 'pastoral-ranch': {
      if (biome === 'tundra') {
        return {
          specialty: 'Venison, Hides',
          technique: 'Subarctic seasonal lichen herding',
          goods: ['livestock'],
          suffixes: ['Reindeer Camp', 'Reindeer Corrals', 'Reindeer Herds'],
        };
      }
      if (elev >= 750 || biome === 'alpine') {
        const isAlpaca = style === 'andean';
        return {
          specialty: isAlpaca ? 'Alpaca Wool' : 'Wool, Mutton',
          technique: 'Transhumance summer upland pastures',
          goods: ['wool'],
          suffixes: isAlpaca ? ['Alpaca Ranch', 'Alpaca Pastures'] : ['Sheep Farm', 'Sheep Pastures', 'Wool Farm'],
        };
      }
      if (biome === 'savanna' || style === 'east-southern-african' || style === 'west-african') {
        const isAfrican = style === 'east-southern-african' || style === 'west-african';
        return {
          specialty: 'Beef, Hides',
          technique: 'Enclosed savanna grazing range',
          goods: ['livestock'],
          suffixes: isAfrican ? ['Kraal', 'Cattle Range', 'Stockyards'] : ['Cattle Range', 'Cattle Ranch', 'Stockyards'],
        };
      }
      if (style === 'nomadic' || biome === 'temperate-grassland') {
        if (roll < 0.36) {
          return {
            specialty: 'Horses',
            technique: 'Open-steppe horse breeding and grazing',
            goods: ['livestock'],
            suffixes: ['Stud Farm', 'Horse Ranch', 'Horse Pastures'],
          };
        }
        if (roll < 0.68) {
          return {
            specialty: 'Wool, Mutton',
            technique: 'Extensive open-steppe wool flocks',
            goods: ['wool'],
            suffixes: ['Sheep Farm', 'Sheep Pastures', 'Wool Farm'],
          };
        }
        return {
          specialty: 'Beef, Hides',
          technique: 'Open-range steppe cattle grazing',
          goods: ['livestock'],
          suffixes: ['Cattle Ranch', 'Stockyards', 'Cattle Pastures'],
        };
      }
      if (roll < 0.52) {
        return {
          specialty: 'Milk, Cheese',
          technique: 'Enclosed meadow dairying and creamery',
          goods: ['dairy'],
          suffixes: ['Dairy Farm', 'Creamery', 'Dairy Pastures'],
        };
      }
      return {
        specialty: 'Wool, Mutton',
        technique: 'Enclosed upland sheep grazing',
        goods: ['wool'],
        suffixes: ['Sheep Farm', 'Sheep Pastures', 'Wool Farm'],
      };
    }

    case 'mine': {
      const dep = resolveMineDeposit(style, biome, elev, tempC, seismic, hasTectonics, onCoast, roll);
      return {
        specialty: dep.specialty,
        technique: dep.isGem
          ? elev >= 900
            ? 'Vein-following adit galleries and sorting tables'
            : 'Alluvial and shaft gem workings with washing troughs'
          : style === 'subterranean-hold'
            ? 'Deep adit gallery and ore-stamping haulage'
            : elev >= 1000
              ? 'Adit drift mine and gravity ore-washing'
              : 'Timbered shaft mine and spoil heaps',
        goods: dep.goods,
        suffixes: dep.suffixes,
      };
    }

    case 'quarry': {
      const stone =
        elev >= 900
          ? roll < 0.55
            ? 'Granite'
            : 'Roofing Slate'
          : biome === 'mediterranean-scrub' || style === 'greco-roman'
            ? roll < 0.55
              ? 'Marble'
              : 'Limestone'
            : 'Building Limestone';
      const qSuffixes =
        stone === 'Marble'
          ? ['Marble Quarry']
          : stone === 'Granite'
            ? ['Granite Quarry']
            : stone === 'Roofing Slate'
              ? ['Slate Quarry']
              : ['Limestone Quarry', 'Stone Quarry'];
      return {
        specialty: stone,
        technique: 'Stepped bench quarrying and wedge splitting',
        goods: ['stone'],
        suffixes: qSuffixes,
      };
    }

    case 'saltworks': {
      return {
        specialty: onCoast ? 'Sea Salt' : 'Brine Salt',
        technique: onCoast
          ? 'Tidal evaporation saltern pans'
          : 'Saline-lake crystallizer pans and boiling house',
        goods: ['salt'],
        suffixes: onCoast ? ['Salt Pans', 'Saltworks'] : ['Saltworks', 'Brine Pans'],
      };
    }

    case 'logging-camp': {
      const isCharcoal = roll < 0.42;
      return {
        specialty: isCharcoal ? 'Charcoal' : 'Structural Timber',
        technique: isCharcoal
          ? 'Coppiced woodland and earthen charcoal clamps'
          : 'Selective felling, sawpits, and river rafting',
        goods: ['timber'],
        suffixes: isCharcoal
          ? ['Charcoal Woods', 'Charcoal Works']
          : ['Logging Camp', 'Lumber Camp'],
      };
    }

    case 'watermill': {
      const fulling = roll < 0.24;
      const paper = !fulling && roll < 0.48;
      const saw = !fulling && !paper && biome.includes('forest') && roll < 0.72;
      return {
        specialty: fulling
          ? 'Wool Cloth'
          : paper
            ? 'Fine Paper'
            : saw
              ? 'Sawn Lumber'
              : 'Stone-Ground Flour',
        technique: fulling
          ? 'Millrace trip-hammers and tenter drying frames'
          : paper
            ? 'Water-driven rag-stamping hammers and drying lofts'
            : saw
              ? 'Water-driven reciprocating sawmill'
              : 'Overshot millrace and buhrstone gristmill',
        goods: fulling ? ['textiles'] : paper ? ['paper'] : saw ? ['timber'] : ['grain'],
        suffixes: fulling
          ? ['Cloth Mill', 'Wool Mill']
          : paper
            ? ['Paper Mill']
            : saw
              ? ['Sawmill', 'Lumber Mill']
              : ['Flour Mill', 'Watermill'],
      };
    }

    case 'windmill': {
      return {
        specialty: 'Stone-Ground Flour',
        technique:
          style === 'islamic-persianate'
            ? 'Vertical-axis Persian panemone windmill'
            : 'Ridge-sited post and tower grain windmill',
        goods: ['grain'],
        suffixes: ['Windmill', 'Flour Windmill'],
      };
    }

    case 'smelter': {
      return {
        specialty: 'Wrought Iron',
        technique:
          style === 'andean'
            ? 'Wind-draft huayrachina hill smelter'
            : style === 'east-asian'
              ? 'Tatara clay-furnace ironworks'
              : 'Charcoal-fired bloomery and trip-hammer forge',
        goods: ['metalware'],
        suffixes: ['Ironworks', 'Smelter', 'Foundry'],
      };
    }

    case 'kiln-works': {
      const glass = roll < 0.22;
      const brick = !glass && roll < 0.62;
      return {
        specialty: glass ? 'Blown Glassware' : brick ? 'Fired Brick' : 'Stoneware Pottery',
        technique:
          style === 'east-asian'
            ? 'Hillside multi-chamber dragon kiln'
            : glass
              ? 'Wood-ash furnace and annealing lehr'
              : 'Updraft clay-pit bottle kilns and drying sheds',
        goods: glass ? ['glassware'] : ['pottery'],
        suffixes: glass ? ['Glassworks'] : brick ? ['Brickworks', 'Brick Kilns'] : ['Pottery Kilns', 'Potteries'],
      };
    }

    case 'brewery-winery': {
      if (style === 'greco-roman' || biome === 'mediterranean-scrub' || (tempC >= 11 && roll < 0.45)) {
        return {
          specialty: 'Estate Wine',
          technique: 'Gravity-fed stone winepress and hillside cellars',
          goods: ['wine'],
          suffixes: ['Winery', 'Wine Cellars'],
        };
      }
      if (style === 'east-asian') {
        return {
          specialty: 'Rice Sake',
          technique: 'Timber kura koji-room and winter fermentation vats',
          goods: ['spirits'],
          suffixes: ['Sake Brewery'],
        };
      }
      if (style === 'andean') {
        return {
          specialty: 'Maize Chicha',
          technique: 'Hearth-boiled courtyard fermentation jars',
          goods: ['spirits'],
          suffixes: ['Chicha Brewery'],
        };
      }
      const isCider = tempC >= 4 && tempC < 15 && roll < 0.45;
      if (isCider) {
        return {
          specialty: 'Pressed Cider',
          technique: 'Stone apple-crushing mill, screw press, and oak casks',
          goods: ['cider'],
          suffixes: ['Cider Mill', 'Cider Press'],
        };
      }
      if (style === 'norse-scandinavian') {
        return {
          specialty: 'Honey Mead',
          technique: 'Spring-fed fermentation vats and cool cellars',
          goods: ['spirits'],
          suffixes: ['Meadery'],
        };
      }
      return {
        specialty: 'Malted Ale',
        technique: 'Spring-fed malthouse, copper mash-tun, and cool cellars',
        goods: ['spirits'],
        suffixes: ['Brewery'],
      };
    }

    case 'tannery-dyeworks': {
      const dye = roll < 0.35;
      return {
        specialty: dye ? 'Dyed Wool Cloth' : 'Bark-Tanned Leather',
        technique: dye
          ? 'Downstream woad and madder dye vats with rinsing channel'
          : 'Downstream lime-soaking pits, oak-bark vats, and drying lofts',
        goods: dye ? ['textiles'] : ['leatherwork'],
        suffixes: dye ? ['Dyeworks'] : ['Tannery'],
      };
    }
  }
}

function defaultRadiusMetersFor(kind: RuralSiteKind): number {
  switch (kind) {
    case 'farmstead':
      return 340;
    case 'orchard-estate':
      return 300;
    case 'pastoral-ranch':
      return 360;
    case 'mine':
      return 240;
    case 'quarry':
      return 230;
    case 'saltworks':
      return 290;
    case 'logging-camp':
      return 250;
    case 'watermill':
      return 190;
    case 'windmill':
      return 200;
    case 'smelter':
      return 210;
    case 'kiln-works':
      return 210;
    case 'brewery-winery':
      return 230;
    case 'tannery-dyeworks':
      return 195;
  }
}

/** Deterministic spatial noise in [0, 1) from cell coordinates for cohesive estate/orchard clusters. */
function coarseClusterHash(lon: number, lat: number, seed: number, freq: number): number {
  const gx = Math.floor(lon * freq);
  const gy = Math.floor(lat * freq);
  let h = (gx * 374761393 + gy * 668265263 + (seed ^ 0x9e3779b9)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

/**
 * Classifies countryside rural land use across every dry-land cell (`cells.ruralLandUse`) and
 * places historically & environmentally grounded `RuralSite` complexes (`state.ruralSites`).
 *
 * Uses strictly its own derived PRNG and reads only terrain, climate, biomes, rivers, cultures,
 * settlements, and non-transit land/sea routes, so results are deterministic, engine-independent,
 * and invariant to rail/airship/teleportation toggles.
 */
export function generateRuralEconomy(state: WorldState): void {
  const { mesh, cells, settlements, cultures, namebases } = state;
  // Clear previously generated unpinned rural-site spur routes before regenerating
  const routes = state.routes;
  const ruralRoutes: Route[] = (state.ruralRoutes ?? []).filter((r) => r.pinned);
  const n = mesh.cellCount;

  if (!cells.ruralLandUse || cells.ruralLandUse.length !== n) {
    cells.ruralLandUse = new Uint8Array(n);
  }
  const landUse = cells.ruralLandUse;

  const pinnedSites = (state.ruralSites ?? []).filter((s) => s.pinned);
  if (n === 0 || settlements.length === 0) {
    state.ruralSites = pinnedSites;
    state.ruralRoutes = ruralRoutes;
    return;
  }

  const seed = deriveSeed(state.meta.worldSeed, 'rural-economy:v1');
  const rng = createPrng(seed);

  const cultureById = new Map<number, Culture>(cultures.map((c) => [c.id, c]));
  const namebaseById = new Map<string, Namebase>(namebases.map((nb) => [nb.id, nb]));
  const settlementById = new Map<number, Settlement>(settlements.map((s) => [s.id, s]));
  const defaultNb = namebases[0];

  // Approximate cell spacing in meters for slope grade computation
  const b = state.meta.bounds;
  const midLatRad = ((b.minLat + b.maxLat) * 0.5 * Math.PI) / 180;
  const mapWidthM =
    ((b.maxLon - b.minLon) * Math.PI) / 180 * state.meta.planetRadiusMeters * Math.max(0.15, detCos(midLatRad));
  const mapHeightM = ((b.maxLat - b.minLat) * Math.PI) / 180 * state.meta.planetRadiusMeters;
  const approxCellSpacingM = Math.max(500, Math.sqrt((mapWidthM * mapHeightM) / Math.max(1, n)));

  // 1. Mark cells traversed by land roads/trails (ignoring rail/airship/teleportation for invariance)
  const onLandRoute = new Uint8Array(n);
  for (const r of routes) {
    if (r.medium !== 'land') continue;
    const path = r.cellPath;
    for (let i = 0; i < path.length; i++) {
      const c = path[i]!;
      if (c < n) onLandRoute[c] = 1;
    }
  }

  // 2. Multi-source BFS over dry land from all settlements (Von Thünen proximity rings)
  const hopDist = new Uint8Array(n);
  hopDist.fill(255);
  const nearestSettId = new Int32Array(n);
  nearestSettId.fill(-1);
  const isSettlementCell = new Uint8Array(n);

  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;
  const sortedSettlements = [...settlements].sort((a, b2) => a.id - b2.id);
  for (const s of sortedSettlements) {
    const c = s.cellId;
    if (c < 0 || c >= n) continue;
    isSettlementCell[c] = 1;
    if (hopDist[c] === 255) {
      hopDist[c] = 0;
      nearestSettId[c] = s.id;
      queue[qTail++] = c;
    }
  }

  const MAX_RURAL_HOPS = 11;
  while (qHead < qTail) {
    const u = queue[qHead++]!;
    const d = hopDist[u]!;
    if (d >= MAX_RURAL_HOPS) continue;
    const nd = d + 1;
    const sid = nearestSettId[u]!;
    const sOff = mesh.cellNeighborOffsets[u]!;
    const eOff = mesh.cellNeighborOffsets[u + 1]!;
    for (let k = sOff; k < eOff; k++) {
      const v = mesh.cellNeighborIds[k]!;
      if (hopDist[v] !== 255) continue;
      if (cells.elevationMeters[v]! < 0 || cells.waterbodyId[v] !== -1) continue;
      hopDist[v] = nd;
      nearestSettId[v] = sid;
      queue[qTail++] = v;
    }
  }

  // 3. Precompute local slope grade, coastal/lake adjacency, and downhill flow angle per dry cell
  const slopeGrade = new Float32Array(n);
  const touchesCoast = new Uint8Array(n);
  const touchesLake = new Uint8Array(n);
  const flowAngle = new Float32Array(n);
  const hasTectonics = (state.tectonicPlates?.length ?? 0) > 0;
  const hasSeismic = Boolean(cells.seismicHazard && cells.seismicHazard.length === n);

  for (let c = 0; c < n; c++) {
    const elev = cells.elevationMeters[c]!;
    if (elev < 0 || cells.waterbodyId[c] !== -1) continue;
    const sOff = mesh.cellNeighborOffsets[c]!;
    const eOff = mesh.cellNeighborOffsets[c + 1]!;
    let maxDiff = 0;
    let bestDownNb = -1;
    let bestDownDiff = -Infinity;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;
    for (let k = sOff; k < eOff; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      const wb = cells.waterbodyId[nb]!;
      if (wb === 0) touchesCoast[c] = 1;
      else if (wb > 0) touchesLake[c] = 1;
      const nbElev = Math.max(0, cells.elevationMeters[nb]!);
      const diff = Math.abs(elev - nbElev);
      if (diff > maxDiff) maxDiff = diff;
      const drop = elev - nbElev;
      if (drop > bestDownDiff) {
        bestDownDiff = drop;
        bestDownNb = nb;
      }
    }
    slopeGrade[c] = maxDiff / approxCellSpacingM;
    if (bestDownNb >= 0) {
      const dx = (mesh.cellLon[bestDownNb]! - cLon) * Math.max(0.2, detCos((cLat * Math.PI) / 180));
      const dy = mesh.cellLat[bestDownNb]! - cLat;
      flowAngle[c] = detAtan2(dy, dx);
    }
  }

  // 4. Classify cell-level macro rural land use
  const clusterFreq = Math.max(0.75, Math.min(6.5, 36 / Math.max(1, b.maxLon - b.minLon)));
  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_RURAL_LAND_USE) !== 0) continue;
    const elev = cells.elevationMeters[c]!;
    if (elev < 0 || cells.waterbodyId[c] !== -1) {
      landUse[c] = RURAL_LAND_USE_CODE.none;
      continue;
    }

    const hops = hopDist[c]!;
    const biome = BIOMES[cells.biomeId[c]!]!;
    if (biome === 'ice' || biome === 'ocean' || biome === 'lake') {
      landUse[c] = RURAL_LAND_USE_CODE.none;
      continue;
    }

    const temp = cells.tempMeanC[c]!;
    const precip = cells.precipMm[c]!;
    const flux = cells.runoffFlux[c]!;
    const slope = slopeGrade[c]!;
    const seismic = hasSeismic ? cells.seismicHazard[c]! : 0;
    const onRoad = onLandRoute[c] === 1;
    const coast = touchesCoast[c] === 1;
    const lake = touchesLake[c] === 1;

    const culture = cultureById.get(cells.cultureId[c]!);
    const style: ArchitecturalStyle = culture?.architecturalStyle ?? 'medieval-european';
    const sett = (nearestSettId[c] ?? -1) >= 0 ? settlementById.get(nearestSettId[c]!) : undefined;
    const popReachBonus = sett && sett.population >= 18_000 ? 2 : sett && sett.population >= 5_000 ? 1 : 0;
    const effHops = hops - (onRoad ? 1 : 0);

    // Beyond settled reach: only high-value nomadic steppe grazing or rich mineral mountains
    if (hops > 8 + popReachBonus) {
      if (
        (style === 'nomadic' || biome === 'temperate-grassland' || biome === 'savanna') &&
        hops <= 11 &&
        cells.polityId[c]! > 0
      ) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else {
        landUse[c] = RURAL_LAND_USE_CODE.none;
      }
      continue;
    }

    const cluster = coarseClusterHash(mesh.cellLon[c]!, mesh.cellLat[c]!, seed, clusterFreq);
    const regime = resolveAgrarianRegime(style, biome, precip, flux, slope);

    // A. Extractive: saltworks on arid/mediterranean coasts & lakes, ore in mountains, stone quarries on rocky hillsides
    const isSaltCoast = (coast || lake) && SALT_BIOMES.has(biome) && hops <= 6 && cluster > 0.56;
    const isMineralUpland =
      hops <= 9 &&
      ((elev >= 720 && slope >= 0.042) ||
        (elev >= 480 && seismic >= 115 && slope >= 0.025) ||
        (elev >= 1200 && biome === 'alpine' && hops <= 6));
    const isQuarryHillside =
      hops <= 5 && elev >= 200 && elev < 640 && slope >= 0.010 && cluster > 0.56;
    if (isSaltCoast || (isMineralUpland && cluster > 0.34) || isQuarryHillside) {
      landUse[c] = RURAL_LAND_USE_CODE['mining-quarry'];
      continue;
    }

    // B. Desert: only habitable along river corridors / oases
    if (biome === 'desert') {
      if (flux >= 5 && hops <= 6) {
        landUse[c] = cluster < 0.28 && hops <= 3 ? RURAL_LAND_USE_CODE.orchard : RURAL_LAND_USE_CODE['arable-irrigated'];
      } else if (flux >= 2 && hops <= 4) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else {
        landUse[c] = RURAL_LAND_USE_CODE.none;
      }
      continue;
    }

    // C. Tundra & Alpine: seasonal pastoralism only
    if (biome === 'tundra' || biome === 'alpine') {
      landUse[c] = hops <= 5 ? RURAL_LAND_USE_CODE.pasture : RURAL_LAND_USE_CODE.none;
      continue;
    }

    // D. Orchards, vineyards, olive groves, tea terraces, spice plantations (inner-middle Von Thünen ring)
    const orchardFavored =
      (biome === 'mediterranean-scrub' && hops <= 5 && cluster < 0.34) ||
      ((biome === 'temperate-deciduous-forest' || biome === 'temperate-rainforest') &&
        hops >= 1 &&
        hops <= 3 &&
        temp >= 10.5 &&
        cluster < 0.17) ||
      ((biome === 'tropical-seasonal-forest' || biome === 'tropical-rainforest') &&
        hops <= 4 &&
        cluster < 0.26) ||
      ((style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') &&
        elev >= 240 &&
        elev <= 1150 &&
        precip >= 850 &&
        hops <= 5 &&
        cluster < 0.30);

    if (orchardFavored) {
      landUse[c] = RURAL_LAND_USE_CODE.orchard;
      continue;
    }

    // E. Arable cultivation (Von Thünen inner-middle ring, extended along rivers & roads)
    const arableReach = (flux >= 6 ? 6 : 4) + popReachBonus;
    const arableSuitable =
      temp >= 5.5 &&
      elev < 1450 &&
      (precip >= 340 || flux >= 5) &&
      (style !== 'nomadic' || hops <= 2 || flux >= 8);

    if (arableSuitable && effHops <= arableReach) {
      // On steeper forested uplands outside the immediate settlement ring, favor forestry or pasture
      if (FOREST_BIOMES.has(biome) && hops >= 3 && (slope >= 0.04 || cluster > 0.62)) {
        landUse[c] = RURAL_LAND_USE_CODE.forestry;
      } else if (
        (biome === 'temperate-grassland' || biome === 'savanna') &&
        hops >= 3 &&
        flux < 5 &&
        cluster > 0.56
      ) {
        landUse[c] = RURAL_LAND_USE_CODE.pasture;
      } else if (regime === 'rice-paddy' || regime === 'chinampa-beds') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-paddy'];
      } else if (regime === 'hillside-terrace') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-terrace'];
      } else if (regime === 'irrigated-basin') {
        landUse[c] = RURAL_LAND_USE_CODE['arable-irrigated'];
      } else {
        landUse[c] = RURAL_LAND_USE_CODE['arable-strips'];
      }
      continue;
    }

    // F. Managed forestry & charcoal woods
    if (FOREST_BIOMES.has(biome) && hops <= 6 + popReachBonus) {
      landUse[c] = RURAL_LAND_USE_CODE.forestry;
      continue;
    }

    // G. Outer ring grazing pastures & rangeland
    if (
      (biome === 'temperate-grassland' ||
        biome === 'savanna' ||
        biome === 'mediterranean-scrub' ||
        biome === 'wetland') &&
      hops <= 7 + popReachBonus
    ) {
      landUse[c] = RURAL_LAND_USE_CODE.pasture;
      continue;
    }

    landUse[c] = RURAL_LAND_USE_CODE.none;
  }

  // 5. Light 1-pass majority smoothing over non-pinned rural cells to eliminate single-cell speckles
  const smoothed = new Uint8Array(landUse);
  const counts = new Uint16Array(9);
  for (let c = 0; c < n; c++) {
    if ((cells.pinnedMask[c]! & PIN_RURAL_LAND_USE) !== 0) continue;
    const cur = landUse[c]!;
    if (cur === RURAL_LAND_USE_CODE.none || cur === RURAL_LAND_USE_CODE['mining-quarry']) continue;
    counts.fill(0);
    let nbTotal = 0;
    let same = 0;
    let best = cur;
    let bestCnt = 0;
    const sOff = mesh.cellNeighborOffsets[c]!;
    const eOff = mesh.cellNeighborOffsets[c + 1]!;
    for (let k = sOff; k < eOff; k++) {
      const nb = mesh.cellNeighborIds[k]!;
      if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
      const v = landUse[nb]!;
      nbTotal++;
      counts[v] = (counts[v] ?? 0) + 1;
      if (v === cur) same++;
      if (v !== RURAL_LAND_USE_CODE.none && counts[v]! > bestCnt) {
        bestCnt = counts[v]!;
        best = v;
      }
    }
    if (nbTotal >= 3 && same === 0 && bestCnt >= 2) {
      smoothed[c] = best;
    }
  }
  landUse.set(smoothed);

  // 2B. Multi-source BFS from ALL settlements & existing land roads (`roadHopDist`) so farms,
  // mills, orchards, kilns, breweries, and ranches stay tightly anchored along the road network
  // rather than stranded 50 km off-road in wilderness dead-ends!
  const roadHopDist = new Uint8Array(n);
  roadHopDist.fill(255);
  {
    const rQueue = new Int32Array(n);
    let rHead = 0;
    let rTail = 0;
    for (let c = 0; c < n; c++) {
      if (isSettlementCell[c] === 1 || (onLandRoute[c] === 1 && cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1)) {
        roadHopDist[c] = 0;
        rQueue[rTail++] = c;
      }
    }
    while (rHead < rTail) {
      const u = rQueue[rHead++]!;
      const du = roadHopDist[u]!;
      if (du >= 8) continue;
      const sOff = mesh.cellNeighborOffsets[u]!;
      const eOff = mesh.cellNeighborOffsets[u + 1]!;
      for (let k = sOff; k < eOff; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (roadHopDist[nb] !== 255) continue;
        if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
        roadHopDist[nb] = du + 1;
        rQueue[rTail++] = nb;
      }
    }
  }

  // 6. Deterministic countryside RuralSite placement (well-spaced across land-use belts, rivers, roads, mines)
  const targetSiteCount = Math.max(
    18,
    Math.min(340, Math.round(settlements.length * 1.85 + Math.sqrt(n) * 0.45)),
  );
  const occupiedCells = new Set<number>();
  for (const s of settlements) occupiedCells.add(s.cellId);
  for (const p of pinnedSites) occupiedCells.add(p.cellId);
  for (const v of state.volcanoes ?? []) occupiedCells.add(v.cellId);

  // Separate settlement clearance (~10-16 km, cleanly outside peri-urban aprons) from
  // site-to-site spacing so rural estates can sit realistically close to market towns without colliding!
  const minSiteSpacingDeg = Math.max(0.06, Math.min(0.65, (b.maxLon - b.minLon) / (Math.sqrt(targetSiteCount) * 2.1)));
  const minSpacingSq = minSiteSpacingDeg * minSiteSpacingDeg;
  const minSettClearDeg = Math.max(0.08, Math.min(0.15, minSiteSpacingDeg * 0.34));
  const minSettClearSq = minSettClearDeg * minSettClearDeg;
  const settlementCoords: Array<[number, number]> = settlements.map((s) => [s.lon, s.lat]);
  const placedCoords: Array<[number, number]> = pinnedSites.map((p) => [p.lon, p.lat]);

  const isTooClose = (lon: number, lat: number, mult = 1.0): boolean => {
    const cosL = Math.max(0.2, detCos((lat * Math.PI) / 180));
    for (let i = 0; i < settlementCoords.length; i++) {
      const dx = (lon - settlementCoords[i]![0]) * cosL;
      const dy = lat - settlementCoords[i]![1];
      if (dx * dx + dy * dy < minSettClearSq) return true;
    }
    const thresh = minSpacingSq * mult * mult;
    for (let i = 0; i < placedCoords.length; i++) {
      const dx = (lon - placedCoords[i]![0]) * cosL;
      const dy = lat - placedCoords[i]![1];
      if (dx * dx + dy * dy < thresh) return true;
    }
    return false;
  };

  interface SiteCandidate {
    cellId: number;
    kind: RuralSiteKind;
    score: number;
  }

  const buckets: Record<RuralSiteKind, SiteCandidate[]> = {
    farmstead: [],
    'orchard-estate': [],
    'pastoral-ranch': [],
    mine: [],
    quarry: [],
    saltworks: [],
    'logging-camp': [],
    watermill: [],
    windmill: [],
    smelter: [],
    'kiln-works': [],
    'brewery-winery': [],
    'tannery-dyeworks': [],
  };

  for (let c = 0; c < n; c++) {
    if (occupiedCells.has(c) || isSettlementCell[c] === 1) continue;
    const lu = landUse[c]!;
    if (lu === RURAL_LAND_USE_CODE.none) continue;
    const hops = hopDist[c]!;
    if (hops < 1 || hops > 7) continue;

    const rHops = roadHopDist[c]!;
    const elev = cells.elevationMeters[c]!;
    const flux = cells.runoffFlux[c]!;
    const slope = slopeGrade[c]!;
    const biome = BIOMES[cells.biomeId[c]!]!;
    const onRoad = onLandRoute[c] === 1;
    const coast = touchesCoast[c] === 1;
    const lake = touchesLake[c] === 1;
    const seismic = hasSeismic ? cells.seismicHazard[c]! : 0;
    const jitter = rng.next() * 0.35;
    const nearRoadNetwork = rHops <= 1 && hops <= 4;
    const proxBonus = (rHops === 0 ? 0.55 : rHops === 1 ? 0.25 : 0) + (hops <= 2 ? 0.35 : hops === 3 ? 0.15 : 0);

    if (lu === RURAL_LAND_USE_CODE['mining-quarry']) {
      if ((coast || lake) && SALT_BIOMES.has(biome) && (hops <= 6 || rHops <= 2)) {
        buckets.saltworks.push({
          cellId: c,
          kind: 'saltworks',
          score: 1.2 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      } else if (elev >= 640 || seismic >= 115) {
        buckets.mine.push({
          cellId: c,
          kind: 'mine',
          score:
            0.9 +
            Math.min(0.8, elev / 1800) +
            (seismic / 255) * 0.4 +
            (onRoad ? 0.3 : 0) +
            proxBonus * 0.5 +
            jitter,
        });
      } else if (rHops <= 2 && hops <= 5) {
        buckets.quarry.push({
          cellId: c,
          kind: 'quarry',
          score: 0.9 + Math.min(0.5, slope * 6) + (onRoad ? 0.45 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.orchard) {
      if (nearRoadNetwork) {
        buckets['orchard-estate'].push({
          cellId: c,
          kind: 'orchard-estate',
          score: 1.0 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      if (rHops <= 1 && hops <= 3 && (flux >= 3 || onRoad) && rng.next() < 0.34) {
        buckets['brewery-winery'].push({
          cellId: c,
          kind: 'brewery-winery',
          score: 0.95 + (onRoad ? 0.4 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.pasture) {
      if (rHops <= 2 && hops <= 5) {
        buckets['pastoral-ranch'].push({
          cellId: c,
          kind: 'pastoral-ranch',
          score: 0.9 + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      if (flux >= 6 && rHops <= 1 && hops <= 3) {
        buckets['tannery-dyeworks'].push({
          cellId: c,
          kind: 'tannery-dyeworks',
          score: 1.05 + (onRoad ? 0.25 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    if (lu === RURAL_LAND_USE_CODE.forestry) {
      if ((rHops <= 2 || flux >= 6) && hops <= 5) {
        buckets['logging-camp'].push({
          cellId: c,
          kind: 'logging-camp',
          score: 0.85 + (flux >= 6 ? 0.35 : 0) + (onRoad ? 0.35 : 0) + proxBonus + jitter,
        });
      }
      // Countryside kilns stay near settlements & roads; smelters are seeded strictly adjacent to placed mines below
      if (rHops <= 1 && hops <= 3 && onRoad) {
        buckets['kiln-works'].push({
          cellId: c,
          kind: 'kiln-works',
          score: 0.85 + (flux >= 4 ? 0.25 : 0) + proxBonus + jitter,
        });
      }
      continue;
    }

    // Arable cells (strips, paddy, terrace, irrigated): farmsteads and mills stay tightly coupled to
    // settlements and established roads (roadHopDist <= 1) so granges are never stranded 50 km off-road!
    if (nearRoadNetwork) {
      buckets.farmstead.push({
        cellId: c,
        kind: 'farmstead',
        score: 1.0 + (onRoad ? 0.4 : 0) + (flux >= 5 ? 0.25 : 0) + proxBonus + jitter,
      });
    }
    if (flux >= 6 && nearRoadNetwork) {
      buckets.watermill.push({
        cellId: c,
        kind: 'watermill',
        score: 1.1 + Math.min(0.4, flux / 40) + (onRoad ? 0.3 : 0) + proxBonus + jitter,
      });
    } else if (
      flux < 4 &&
      slope < 0.03 &&
      nearRoadNetwork &&
      (coast ||
        biome === 'temperate-grassland' ||
        biome === 'mediterranean-scrub' ||
        biome === 'temperate-deciduous-forest')
    ) {
      buckets.windmill.push({
        cellId: c,
        kind: 'windmill',
        score: 0.95 + (coast ? 0.3 : 0) + (onRoad ? 0.25 : 0) + proxBonus + jitter,
      });
    }
    if (rHops <= 1 && hops <= 3 && onRoad && rng.next() < 0.28) {
      buckets['brewery-winery'].push({ cellId: c, kind: 'brewery-winery', score: 0.85 + proxBonus + jitter });
    }
    if (rHops <= 1 && hops <= 3 && flux >= 6 && rng.next() < 0.24) {
      buckets['tannery-dyeworks'].push({ cellId: c, kind: 'tannery-dyeworks', score: 0.88 + proxBonus + jitter });
    }
    if (rHops <= 1 && hops <= 3 && onRoad && rng.next() < 0.22) {
      buckets['kiln-works'].push({ cellId: c, kind: 'kiln-works', score: 0.82 + proxBonus + jitter });
    }
  }

  // Quota allocation across categories so every world gets a balanced, recognizable countryside
  const quotas: Array<[RuralSiteKind, number]> = [
    ['mine', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['quarry', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['saltworks', Math.max(1, Math.round(targetSiteCount * 0.05))],
    ['watermill', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['windmill', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['smelter', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['kiln-works', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['tannery-dyeworks', Math.max(2, Math.round(targetSiteCount * 0.05))],
    ['brewery-winery', Math.max(2, Math.round(targetSiteCount * 0.06))],
    ['orchard-estate', Math.max(3, Math.round(targetSiteCount * 0.11))],
    ['pastoral-ranch', Math.max(3, Math.round(targetSiteCount * 0.10))],
    ['logging-camp', Math.max(2, Math.round(targetSiteCount * 0.07))],
    ['farmstead', Math.max(4, Math.round(targetSiteCount * 0.14))],
  ];

  const ruralSites: RuralSite[] = [...pinnedSites];
  let nextSiteId = pinnedSites.reduce((m, s) => Math.max(m, s.id), 0) + 1;
  const usedNames = new Set<string>(pinnedSites.map((s) => s.name));
  const usedSiteCells = new Set<number>(occupiedCells);
  const placedOreMineCells: number[] = [];
  const seenGemSpecialties = new Set<string>();

  for (const [kind, quota] of quotas) {
    // Smelters / bloomeries are sited strictly within 1-2 cells of an actual placed ore mine
    // where wood charcoal or waterpower meets the ore — never isolated 200 km away in wilderness!
    if (kind === 'smelter' && placedOreMineCells.length > 0) {
      const smelterSeen = new Set<number>();
      for (const mineCell of placedOreMineCells) {
        const ring1: number[] = [];
        const s1 = mesh.cellNeighborOffsets[mineCell]!;
        const e1 = mesh.cellNeighborOffsets[mineCell + 1]!;
        for (let k = s1; k < e1; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1) ring1.push(nb);
        }
        const candidates2 = new Set<number>(ring1);
        for (const r1 of ring1) {
          const s2 = mesh.cellNeighborOffsets[r1]!;
          const e2 = mesh.cellNeighborOffsets[r1 + 1]!;
          for (let k = s2; k < e2; k++) {
            const nb2 = mesh.cellNeighborIds[k]!;
            if (cells.elevationMeters[nb2]! >= 0 && cells.waterbodyId[nb2] === -1) candidates2.add(nb2);
          }
        }
        for (const c of candidates2) {
          if (c === mineCell || smelterSeen.has(c) || usedSiteCells.has(c) || isSettlementCell[c] === 1) continue;
          smelterSeen.add(c);
          const bName = BIOMES[cells.biomeId[c]!]!;
          const isWooded = FOREST_BIOMES.has(bName);
          const hasStream = (cells.runoffFlux[c] ?? 0) >= 5;
          if (!isWooded && !hasStream && onLandRoute[c] !== 1) continue;
          const isAdj1 = ring1.includes(c);
          buckets.smelter.push({
            cellId: c,
            kind: 'smelter',
            score:
              (isAdj1 ? 1.3 : 0.95) +
              (isWooded ? 0.35 : 0) +
              (hasStream ? 0.35 : 0) +
              (onLandRoute[c] === 1 ? 0.25 : 0) +
              rng.next() * 0.2,
          });
        }
      }
    }

    const list = buckets[kind];
    list.sort((a, b2) => b2.score - a.score || a.cellId - b2.cellId);
    let placedForKind = 0;
    const spacingMult = kind === 'mine' || kind === 'saltworks' ? 0.72 : kind === 'smelter' ? 0.45 : 1.0;

    for (let i = 0; i < list.length && placedForKind < quota; i++) {
      const cand = list[i]!;
      const c = cand.cellId;
      if (usedSiteCells.has(c)) continue;
      const lon = mesh.cellLon[c]!;
      const lat = mesh.cellLat[c]!;
      if (isTooClose(lon, lat, spacingMult)) continue;

      const cultureId = cells.cultureId[c]!;
      const culture = cultureById.get(cultureId);
      const style: ArchitecturalStyle = culture?.architecturalStyle ?? 'medieval-european';
      const biome = BIOMES[cells.biomeId[c]!]!;
      const elev = cells.elevationMeters[c]!;
      const temp = cells.tempMeanC[c]!;
      const precip = cells.precipMm[c]!;
      const flux = cells.runoffFlux[c]!;
      const slope = slopeGrade[c]!;
      const onCoast = touchesCoast[c] === 1;
      const regime = resolveAgrarianRegime(style, biome, precip, flux, slope);

      const siteSeed = deriveSeed(seed, `rural-site:${c}:${kind}`);
      const siteRng = createPrng(siteSeed);
      const seismic = hasSeismic ? cells.seismicHazard![c]! : 0;
      let desc = describeRuralSite(
        kind,
        regime,
        biome,
        style,
        elev,
        temp,
        seismic,
        onCoast,
        hasTectonics,
        siteRng.next(),
      );
      // Encourage geological diversity across gem mines so iconic deposits (Diamond, Ruby,
      // Sapphire, Emerald, Turquoise, Opal, Jade, Topaz, Aquamarine, Amethyst, Garnet, Amber)
      // appear instead of repeating the same gem everywhere.
      if (kind === 'mine' && desc.goods.includes('gems')) {
        if (seenGemSpecialties.has(desc.specialty)) {
          const maxGemRoll = seismic >= 95 || elev >= 1100 ? 0.45 : hasTectonics ? 0.39 : 0.31;
          for (let attempt = 0; attempt < 12; attempt++) {
            const alt = describeRuralSite(
              kind,
              regime,
              biome,
              style,
              elev,
              temp,
              seismic,
              onCoast,
              hasTectonics,
              siteRng.next() * maxGemRoll,
            );
            if (alt.goods.includes('gems') && !seenGemSpecialties.has(alt.specialty)) {
              desc = alt;
              break;
            }
          }
        }
        seenGemSpecialties.add(desc.specialty);
      }

      const nb = (culture ? namebaseById.get(culture.namebaseId) : undefined) ?? defaultNb;
      const suffix = desc.suffixes[Math.floor(siteRng.next() * desc.suffixes.length)] ?? 'Works';
      let baseName = nb ? generateBurgName(nb, siteRng, usedNames) : `Site ${nextSiteId}`;
      let fullName = `${baseName} ${suffix}`;
      if (usedNames.has(fullName)) {
        baseName = nb ? generateBurgName(nb, siteRng, usedNames) : `Site ${nextSiteId}`;
        fullName = `${baseName} ${suffix}`;
      }
      usedNames.add(fullName);

      // Orientation aligned to river flow, hillslope contour, or gentle deterministic angle
      const orientationRad =
        flux >= 6
          ? flowAngle[c]!
          : slope >= 0.025
            ? flowAngle[c]! + Math.PI * 0.5
            : (siteRng.next() - 0.5) * Math.PI;

      ruralSites.push({
        id: nextSiteId++,
        name: fullName,
        kind,
        category: ruralSiteCategoryOf(kind),
        specialty: desc.specialty,
        technique: desc.technique,
        regime,
        cellId: c,
        lon,
        lat,
        polityId: cells.polityId[c]!,
        cultureId,
        style,
        nearestSettlementId: nearestSettId[c]!,
        orientationRad,
        radiusMeters: Math.round(defaultRadiusMetersFor(kind) * (0.88 + siteRng.next() * 0.24)),
        siteSeed,
        goods: desc.goods,
        siteContext: {
          onRiver: flux >= 6,
          onCoast,
          nearRoad: onLandRoute[c] === 1,
          slopeGrade: Number(slope.toFixed(4)),
          elevationMeters: Math.round(elev),
        },
        pinned: false,
      });

      usedSiteCells.add(c);
      if (kind === 'mine' && desc.goods.includes('ore')) {
        placedOreMineCells.push(c);
      }
      placedCoords.push([lon, lat]);
      placedForKind++;
    }
  }

  // 7. Build first-class terrain-routed `Route` spurs connecting countryside mines, quarries,
  // saltworks, smelters, and off-road sites cleanly into the existing road & city gate network.
  const settlementByCell = new Map<number, Settlement>(sortedSettlements.map((s) => [s.cellId, s]));
  const networkCoordByCell = new Map<number, [number, number]>();
  const networkSettByCell = new Map<number, number>();
  for (const s of sortedSettlements) {
    networkCoordByCell.set(s.cellId, [s.lon, s.lat]);
    networkSettByCell.set(s.cellId, s.id);
  }
  for (const r of routes) {
    if (r.medium !== 'land' || r.toRuralSiteId !== undefined) continue;
    const path = r.cellPath;
    const coords = r.coordinates;
    const ptCount = coords.length >>> 1;
    if (path.length === 0 || ptCount === 0) continue;
    for (let i = 0; i < path.length; i++) {
      const c = path[i]!;
      if (c >= n || networkCoordByCell.has(c)) continue;
      const cx = mesh.cellLon[c]!;
      const cy = mesh.cellLat[c]!;
      const approxIdx = Math.min(ptCount - 1, Math.round((i / Math.max(1, path.length - 1)) * (ptCount - 1)));
      const lo = Math.max(0, approxIdx - 4);
      const hi = Math.min(ptCount - 1, approxIdx + 4);
      let bestX = cx;
      let bestY = cy;
      let bestD2 = Infinity;
      for (let k = lo; k <= hi; k++) {
        const px = coords[k * 2]!;
        const py = coords[k * 2 + 1]!;
        const d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestX = px;
          bestY = py;
        }
      }
      networkCoordByCell.set(c, [bestX, bestY]);
      networkSettByCell.set(c, nearestSettId[c]! >= 0 ? nearestSettId[c]! : r.fromSettlementId);
    }
  }

  const spurPriority = (k: RuralSiteKind): number => {
    if (k === 'mine' || k === 'quarry' || k === 'saltworks') return 0;
    if (k === 'smelter' || k === 'kiln-works' || k === 'brewery-winery') return 1;
    return 2;
  };
  const sitesForSpurs = [...ruralSites].sort((a, b2) => spurPriority(a.kind) - spurPriority(b2.kind) || a.id - b2.id);

  // Reusable Dijkstra buffers for fast bounded spur routing
  const distArr = new Float64Array(n);
  const parentArr = new Int32Array(n);
  const hopsArr = new Uint8Array(n);
  const seenArr = new Uint32Array(n);
  let searchGen = 0;
  const MAX_SPUR_HOPS = 24;
  const R = state.meta.planetRadiusMeters;

  const pushRuralRoute = (
    site: RuralSite,
    cellChainFromNetwork: number[],
    startCoord: [number, number],
    fromSettlementId: number,
    surface: 'trail' | 'unpaved-road',
  ): void => {
    let smoothPts: Array<[number, number]>;
    if (cellChainFromNetwork.length >= 2) {
      smoothPts = smoothSingleRoadChainCoords(state, cellChainFromNetwork, settlementByCell);
      if (smoothPts.length >= 2) {
        smoothPts[0] = [Math.fround(startCoord[0]), Math.fround(startCoord[1])];
        smoothPts[smoothPts.length - 1] = [Math.fround(site.lon), Math.fround(site.lat)];
      }
    } else {
      smoothPts = [
        [Math.fround(startCoord[0]), Math.fround(startCoord[1])],
        [Math.fround(site.lon), Math.fround(site.lat)],
      ];
    }
    if (smoothPts.length < 2) return;
    const flat = new Float32Array(smoothPts.length * 2);
    let lengthM = 0;
    for (let i = 0; i < smoothPts.length; i++) {
      flat[i * 2] = smoothPts[i]![0];
      flat[i * 2 + 1] = smoothPts[i]![1];
      if (i > 0) {
        lengthM += haversineMeters(
          smoothPts[i - 1]![0],
          smoothPts[i - 1]![1],
          smoothPts[i]![0],
          smoothPts[i]![1],
          R,
        );
      }
    }
    const route: Route = {
      id: 900_000 + site.id,
      medium: 'land',
      surface,
      cellPath: Uint32Array.from(cellChainFromNetwork),
      coordinates: flat,
      lengthMeters: lengthM,
      fromSettlementId,
      toSettlementId: -1,
      toRuralSiteId: site.id,
      traffic: {
        trade: surface === 'unpaved-road' ? 0.32 : 0.16,
        administrative: 0,
        pilgrimage: 0,
        military: 0,
      },
      pinned: false,
    };
    ruralRoutes.push(route);
  };

  for (const site of sitesForSpurs) {
    const startCell = site.cellId;
    if (startCell < 0 || startCell >= n) continue;

    const isCartSpur =
      site.kind === 'mine' ||
      site.kind === 'quarry' ||
      site.kind === 'smelter' ||
      site.kind === 'saltworks' ||
      site.kind === 'kiln-works' ||
      site.kind === 'brewery-winery';
    const spurSurface: 'trail' | 'unpaved-road' = isCartSpur ? 'unpaved-road' : 'trail';

    const directTarget = networkCoordByCell.get(startCell);
    if (directTarget) {
      const d = Math.hypot(directTarget[0] - site.lon, directTarget[1] - site.lat);
      if (d > 0.0004) {
        const fromId = networkSettByCell.get(startCell) ?? site.nearestSettlementId;
        pushRuralRoute(site, [startCell], directTarget, fromId, spurSurface);
      }
      continue;
    }

    // Bounded Dijkstra over dry land cells to the nearest road/settlement/trunk-spur cell
    searchGen++;
    const heap = new MinHeap();
    seenArr[startCell] = searchGen;
    distArr[startCell] = 0;
    parentArr[startCell] = -1;
    hopsArr[startCell] = 0;
    heap.push(startCell, 0);

    let goalCell = -1;
    while (heap.size > 0) {
      const dU = heap.peekKey();
      const u = heap.popId();
      if (dU > distArr[u]! + 1e-12) continue;
      if (u !== startCell && networkCoordByCell.has(u)) {
        goalCell = u;
        break;
      }
      const hU = hopsArr[u]!;
      if (hU >= MAX_SPUR_HOPS) continue;

      const uLon = mesh.cellLon[u]!;
      const uLat = mesh.cellLat[u]!;
      const uElev = cells.elevationMeters[u]!;
      const cosLat = Math.max(0.2, detCos((uLat * Math.PI) / 180));
      const sOff = mesh.cellNeighborOffsets[u]!;
      const eOff = mesh.cellNeighborOffsets[u + 1]!;
      for (let k = sOff; k < eOff; k++) {
        const v = mesh.cellNeighborIds[k]!;
        const vElev = cells.elevationMeters[v]!;
        if (vElev < 0 || cells.waterbodyId[v] !== -1) continue;
        const dx = (mesh.cellLon[v]! - uLon) * cosLat;
        const dy = mesh.cellLat[v]! - uLat;
        const stepDist = Math.hypot(dx, dy);
        const climb = Math.abs(vElev - uElev);
        const riverPen = (cells.runoffFlux[v] ?? 0) >= 14 ? 0.55 : 0;
        const stepCost = stepDist * (1 + climb / 260 + riverPen);
        const nd = dU + stepCost;

        if (seenArr[v] !== searchGen || nd < distArr[v]!) {
          seenArr[v] = searchGen;
          distArr[v] = nd;
          parentArr[v] = u;
          hopsArr[v] = hU + 1;
          heap.push(v, nd);
        }
      }
    }

    if (goalCell >= 0) {
      // Trace goalCell -> ... -> startCell (from settlement/road OUTWARD to the rural site!)
      const cellChainFromNetwork: number[] = [];
      let cur = goalCell;
      while (cur >= 0) {
        cellChainFromNetwork.push(cur);
        if (cur === startCell) break;
        cur = parentArr[cur]!;
      }
      const startCoord = networkCoordByCell.get(goalCell) ?? [mesh.cellLon[goalCell]!, mesh.cellLat[goalCell]!];
      const fromId = settlementByCell.get(goalCell)?.id ?? networkSettByCell.get(goalCell) ?? site.nearestSettlementId;
      pushRuralRoute(site, cellChainFromNetwork, startCoord, fromId, spurSurface);

      // Register spur cells so neighboring mines/smelters branch cleanly off this haulage road
      for (let i = 1; i < cellChainFromNetwork.length; i++) {
        const cid = cellChainFromNetwork[i]!;
        if (!networkCoordByCell.has(cid)) {
          networkCoordByCell.set(
            cid,
            cid === startCell ? [site.lon, site.lat] : [mesh.cellLon[cid]!, mesh.cellLat[cid]!],
          );
          networkSettByCell.set(cid, fromId);
        }
      }
    }
  }

  // Deterministic ordering by id
  ruralSites.sort((a, b2) => a.id - b2.id);
  ruralRoutes.sort((a, b2) => a.id - b2.id);
  state.ruralSites = ruralSites;
  state.ruralRoutes = ruralRoutes;
}

/**
 * Remaps `state.ruralSites` lon/lat, `orientationRad`, and `state.ruralRoutes` during world rescale/rotation.
 */
export function remapRuralSites(
  state: WorldState,
  remapPoint: (lon: number, lat: number) => [number, number],
  quarterTurnsCw: 0 | 1 | 2 | 3,
): void {
  const sites = state.ruralSites;
  if (sites && sites.length > 0) {
    const rotDelta = -quarterTurnsCw * (Math.PI * 0.5);
    for (const site of sites) {
      const [lon, lat] = remapPoint(site.lon, site.lat);
      site.lon = lon;
      site.lat = lat;
      if (quarterTurnsCw !== 0) {
        site.orientationRad = detAtan2(detSin(site.orientationRad + rotDelta), detCos(site.orientationRad + rotDelta));
      }
    }
  }
  const ruralRoutes = state.ruralRoutes;
  if (ruralRoutes && ruralRoutes.length > 0) {
    const R = state.meta.planetRadiusMeters;
    for (const r of ruralRoutes) {
      const coords = r.coordinates;
      let lengthM = 0;
      for (let i = 0; i + 1 < coords.length; i += 2) {
        const [lon, lat] = remapPoint(coords[i]!, coords[i + 1]!);
        coords[i] = lon;
        coords[i + 1] = lat;
        if (i >= 2) {
          lengthM += haversineMeters(coords[i - 2]!, coords[i - 1]!, lon, lat, R);
        }
      }
      r.lengthMeters = lengthM;
    }
  }
}
