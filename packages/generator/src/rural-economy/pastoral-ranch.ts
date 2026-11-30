import type { DescribeRuralSiteArgs } from './describe-rural-site-args.js';
import type { SiteDescriptor } from './resolve-mine-deposit.js';

/** Part of `describeRuralSite`: the case pastoral ranch */
export function describeRuralSitePastoralRanch(args: DescribeRuralSiteArgs): SiteDescriptor {
  const { biome, elev, roll, style } = args;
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
