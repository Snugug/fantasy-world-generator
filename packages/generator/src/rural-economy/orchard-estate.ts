import type { DescribeRuralSiteArgs } from './describe-rural-site-args.js';
import type { SiteDescriptor } from './resolve-mine-deposit.js';

/** Part of `describeRuralSite`: the case orchard estate */
export function describeRuralSiteOrchardEstate(args: DescribeRuralSiteArgs): SiteDescriptor {
  const { biome, elev, roll, style, tempC } = args;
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
