// `resolveAgrarianRegime`, `MineDepositInfo`, `resolveMineDeposit`, `SiteDescriptor`, `SALT_BIOMES`, `FOREST_BIOMES`.
import type { AgrarianRegime, ArchitecturalStyle, Biome, TradeGood } from '@fantasy-maps/core';

export const SALT_BIOMES: ReadonlySet<Biome> = new Set(['desert', 'mediterranean-scrub', 'savanna']);

export const FOREST_BIOMES: ReadonlySet<Biome> = new Set([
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

export interface SiteDescriptor {
  specialty: string;
  technique: string;
  goods: TradeGood[];
  suffixes: readonly string[];
}
