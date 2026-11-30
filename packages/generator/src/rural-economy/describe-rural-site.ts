// `describeRuralSite`.
import { describeRuralSiteBreweryWinery } from './brewery-winery.js';
import type { DescribeRuralSiteArgs } from './describe-rural-site-args.js';
import { describeRuralSiteFarmstead } from './farmstead.js';
import { describeRuralSiteOrchardEstate } from './orchard-estate.js';
import { describeRuralSitePastoralRanch } from './pastoral-ranch.js';
import { resolveMineDeposit, type SiteDescriptor } from './resolve-mine-deposit.js';
import type { AgrarianRegime, ArchitecturalStyle, Biome, RuralSiteKind } from '@fantasy-maps/core';

export function describeRuralSite(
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
  const args: DescribeRuralSiteArgs = { kind, regime, biome, style, elev, tempC, seismic, onCoast, hasTectonics, roll };
  switch (kind) {
    case 'farmstead': {
      return describeRuralSiteFarmstead(args);
    }

    case 'orchard-estate': {
      return describeRuralSiteOrchardEstate(args);
    }

    case 'pastoral-ranch': {
      return describeRuralSitePastoralRanch(args);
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
      return describeRuralSiteBreweryWinery(args);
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
