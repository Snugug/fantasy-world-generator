import type { DescribeRuralSiteArgs } from './describe-rural-site-args.js';
import type { SiteDescriptor } from './resolve-mine-deposit.js';

/** Part of `describeRuralSite`: the case brewery winery */
export function describeRuralSiteBreweryWinery(args: DescribeRuralSiteArgs): SiteDescriptor {
  const { biome, roll, style, tempC } = args;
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
