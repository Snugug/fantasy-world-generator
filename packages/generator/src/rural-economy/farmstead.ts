import type { DescribeRuralSiteArgs } from './describe-rural-site-args.js';
import type { SiteDescriptor } from './resolve-mine-deposit.js';

/** Part of `describeRuralSite`: the case farmstead */
export function describeRuralSiteFarmstead(args: DescribeRuralSiteArgs): SiteDescriptor {
  const { regime, roll, style, tempC } = args;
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
