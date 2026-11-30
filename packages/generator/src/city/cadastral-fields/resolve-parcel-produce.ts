// `resolveParcelProduce`.
import type { ParcelProduceContext, ParcelProduceInfo } from './bisect-convex-poly.js';
import type { AgrarianRegime, ArchitecturalStyle, Biome, CityGroundKind } from '@fantasy-maps/core';

/**
 * Resolves a historically, climatically, and culturally grounded single-crop, orchard,
 * vineyard, livestock, or market-garden label, parcel form, and primary `TradeGood`.
 * Polyculture is preserved only where historically accurate (e.g., Mesoamerican Three Sisters milpa).
 */
export function resolveParcelProduce(
  kind: CityGroundKind,
  regime: AgrarianRegime,
  style: ArchitecturalStyle,
  biome: Biome,
  tempC: number,
  precipMm: number,
  roll: number,
  ctx?: ParcelProduceContext,
): ParcelProduceInfo {
  const isMedOrOliveClimate =
    biome === 'mediterranean-scrub' ||
    ((style === 'greco-roman' || style === 'islamic-persianate') && tempC >= 11.5) ||
    (tempC >= 14.5 && precipMm <= 920 && biome !== 'desert' && biome !== 'tundra');
  const isWineClimate =
    isMedOrOliveClimate ||
    (tempC >= 10.5 &&
      tempC <= 24.5 &&
      precipMm <= 1250 &&
      biome !== 'desert' &&
      biome !== 'tundra' &&
      biome !== 'alpine' &&
      biome !== 'boreal-forest');

  if (kind === 'orchard') {
    if (biome === 'desert') {
      if (roll < 0.56) return { label: 'Date Palm Grove', form: 'Oasis orchard', good: 'fruit' };
      if (roll < 0.80) return { label: 'Pomegranate Grove', form: 'Oasis orchard', good: 'fruit' };
      return { label: 'Fig Orchard', form: 'Oasis orchard', good: 'fruit' };
    }
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest') {
      if (style === 'maya' || style === 'central-mexican') {
        if (roll < 0.50) return { label: 'Cacao Grove', form: 'Shade grove', good: 'spices' };
        if (roll < 0.78) return { label: 'Avocado Orchard', form: 'Orchard', good: 'fruit' };
        return { label: 'Sapote Orchard', form: 'Orchard', good: 'fruit' };
      }
      if (roll < 0.34) return { label: 'Citrus Orchard', form: 'Orchard', good: 'fruit' };
      if (roll < 0.62) return { label: 'Mango Orchard', form: 'Orchard', good: 'fruit' };
      if (roll < 0.84) return { label: 'Pepper Grove', form: 'Spice grove', good: 'spices' };
      return { label: 'Banana Grove', form: 'Orchard', good: 'fruit' };
    }
    if (style === 'east-asian' || style === 'south-asian' || style === 'xianxia-celestial') {
      if (roll < 0.34) return { label: 'Tea Plantation', form: 'Tea terraces', good: 'spices', isTrellis: true };
      if (roll < 0.64) return { label: 'Mulberry Grove', form: 'Silk grove', good: 'textiles' };
      if (roll < 0.84) return { label: 'Peach Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Persimmon Orchard', form: 'Orchard', good: 'fruit' };
    }
    if (isMedOrOliveClimate) {
      if (roll < 0.40) return { label: 'Wine Vineyard', form: 'Vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.78) return { label: 'Olive Grove', form: 'Olive orchard', good: 'olive-oil' };
      if (roll < 0.90) return { label: 'Fig Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Almond Orchard', form: 'Orchard', good: 'fruit' };
    }
    if (isWineClimate) {
      if (roll < 0.34) return { label: 'Wine Vineyard', form: 'Vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.60) return { label: 'Apple Orchard', form: 'Orchard', good: 'cider' };
      if (roll < 0.76) return { label: 'Pear Orchard', form: 'Orchard', good: 'cider' };
      if (roll < 0.88) return { label: 'Plum Orchard', form: 'Orchard', good: 'fruit' };
      return { label: 'Hop Yard', form: 'Hop yard', good: 'spirits', isTrellis: true };
    }
    // Cool northern / boreal / high-latitude orchards (apple, sour-cherry, plum, hops)
    if (roll < 0.38) return { label: 'Apple Orchard', form: 'Orchard', good: 'cider' };
    if (roll < 0.64) return { label: 'Sour-Cherry Orchard', form: 'Orchard', good: 'fruit' };
    if (roll < 0.82) return { label: 'Plum Orchard', form: 'Orchard', good: 'fruit' };
    return { label: 'Hop Yard', form: 'Hop yard', good: 'spirits', isTrellis: true };
  }

  if (kind === 'pasture') {
    if (ctx?.isDraftPaddock) {
      return roll < 0.55
        ? { label: 'Oxen Paddock', form: 'Draft paddock', good: 'livestock' }
        : { label: 'Horse Paddock', form: 'Draft paddock', good: 'livestock' };
    }
    if (biome === 'tundra') {
      return { label: 'Reindeer Range', form: 'Pasture', good: 'livestock' };
    }
    if (biome === 'alpine' || style === 'andean') {
      if (style === 'andean') {
        return roll < 0.55
          ? { label: 'Alpaca Pasture', form: 'Highland pasture', good: 'wool' }
          : { label: 'Llama Pasture', form: 'Highland pasture', good: 'livestock' };
      }
      return roll < 0.58
        ? { label: 'Mountain Sheep Pasture', form: 'Upland pasture', good: 'wool' }
        : { label: 'Goat Pasture', form: 'Upland pasture', good: 'dairy' };
    }
    if (biome === 'savanna' || style === 'east-southern-african' || style === 'west-african') {
      return roll < 0.62
        ? { label: 'Cattle Range', form: 'Grazing range', good: 'livestock' }
        : { label: 'Goat Pasture', form: 'Pasture', good: 'dairy' };
    }
    if (biome === 'desert') {
      return roll < 0.60
        ? { label: 'Camel Pasture', form: 'Scrub pasture', good: 'livestock' }
        : { label: 'Goat Pasture', form: 'Scrub pasture', good: 'dairy' };
    }
    if (style === 'nomadic' || biome === 'temperate-grassland') {
      if (roll < 0.34) return { label: 'Horse Pasture', form: 'Steppe pasture', good: 'livestock' };
      if (roll < 0.68) return { label: 'Sheep Pasture', form: 'Steppe pasture', good: 'wool' };
      return { label: 'Cattle Pasture', form: 'Steppe pasture', good: 'livestock' };
    }
    if (ctx?.nearRiver) {
      return roll < 0.58
        ? { label: 'Dairy Pasture', form: 'Water-meadow', good: 'dairy' }
        : { label: 'Hay Meadow', form: 'Water-meadow', good: 'livestock' };
    }
    if (roll < 0.40) return { label: 'Dairy Pasture', form: 'Pasture', good: 'dairy' };
    if (roll < 0.74) return { label: 'Sheep Pasture', form: 'Pasture', good: 'wool' };
    if (roll < 0.90) return { label: 'Cattle Pasture', form: 'Pasture', good: 'livestock' };
    return { label: 'Hay Meadow', form: 'Meadow', good: 'livestock' };
  }

  if (kind === 'garden') {
    if (biome === 'tropical-rainforest' || biome === 'tropical-seasonal-forest' || style === 'maya' || style === 'central-mexican') {
      if (roll < 0.45) return { label: 'Chili Plots', form: 'Vegetable garden', good: 'spices' };
      if (roll < 0.78) return { label: 'Squash Plots', form: 'Vegetable garden', good: 'fruit' };
      return { label: 'Herb Beds', form: 'Herb garden', good: 'spices' };
    }
    if (style === 'east-asian' || style === 'southeast-asian') {
      if (roll < 0.45) return { label: 'Cabbage Beds', form: 'Vegetable garden', good: 'grain' };
      if (roll < 0.78) return { label: 'Ginger Beds', form: 'Herb garden', good: 'spices' };
      return { label: 'Lotus Plots', form: 'Garden plot', good: 'spices' };
    }
    if (roll < 0.36) return { label: 'Vegetable Plots', form: 'Vegetable garden', good: 'grain' };
    if (roll < 0.64) return { label: 'Cabbage Plots', form: 'Vegetable garden', good: 'grain' };
    if (roll < 0.84) return { label: 'Root Crops', form: 'Vegetable garden', good: 'grain' };
    return { label: 'Herb Beds', form: 'Herb garden', good: 'spices' };
  }

  if (kind === 'paddy') {
    if (regime === 'chinampa-beds') {
      if (roll < 0.50) return { label: 'Maize', form: 'Raised canal bed', good: 'grain' };
      if (roll < 0.78) return { label: 'Amaranth', form: 'Raised canal bed', good: 'grain' };
      return { label: 'Squash', form: 'Raised canal bed', good: 'fruit' };
    }
    if (roll < 0.62) return { label: 'Wet Rice', form: 'Flooded paddy', good: 'grain' };
    if (roll < 0.85) return { label: 'Glutinous Rice', form: 'Flooded paddy', good: 'grain' };
    return { label: 'Taro', form: 'Flooded paddy', good: 'grain' };
  }

  if (kind === 'terrace') {
    if (style === 'andean') {
      if (roll < 0.48) return { label: 'Potatoes', form: 'Stone terrace', good: 'grain' };
      if (roll < 0.78) return { label: 'Quinoa', form: 'Stone terrace', good: 'grain' };
      return { label: 'Maize', form: 'Stone terrace', good: 'grain' };
    }
    if (style === 'east-asian' || style === 'southeast-asian' || style === 'south-asian') {
      if (roll < 0.50) return { label: 'Terraced Rice', form: 'Hillside terrace', good: 'grain' };
      if (roll < 0.76) return { label: 'Millet', form: 'Hillside terrace', good: 'grain' };
      if (roll < 0.90) return { label: 'Tea', form: 'Hillside terrace', good: 'spices' };
      return { label: 'Buckwheat', form: 'Hillside terrace', good: 'grain' };
    }
    if (isMedOrOliveClimate) {
      if (roll < 0.36) return { label: 'Durum Wheat', form: 'Stone terrace', good: 'grain' };
      if (roll < 0.64) return { label: 'Wine Grapes', form: 'Terraced vineyard', good: 'wine', isTrellis: true };
      if (roll < 0.86) return { label: 'Olives', form: 'Olive terrace', good: 'olive-oil' };
      return { label: 'Barley', form: 'Stone terrace', good: 'grain' };
    }
    if (roll < 0.34) return { label: 'Rye', form: 'Hillside terrace', good: 'grain' };
    if (roll < 0.62) return { label: 'Oats', form: 'Hillside terrace', good: 'grain' };
    if (roll < 0.84) return { label: 'Barley', form: 'Hillside terrace', good: 'grain' };
    return { label: 'Fallow', form: 'Hillside terrace', good: 'livestock' };
  }

  if (kind === 'quarry-pit') return { label: 'Stone Quarry', form: 'Quarry', good: 'stone' };
  if (kind === 'salt-pan') return { label: 'Salt Pans', form: 'Saltworks', good: 'salt' };
  if (kind === 'industrial-yard') return { label: 'Craft Yard', form: 'Industrial yard', good: 'metalware' };

  // Arable fields ('field')
  const fieldForm =
    regime === 'centuriated-grid'
      ? 'Surveyed field'
      : regime === 'bocage-paddocks'
        ? 'Hedged field'
        : regime === 'irrigated-basin'
          ? 'Irrigated basin'
          : regime === 'agroforestry-milpa'
            ? 'Forest clearing'
            : 'Open-field strip';

  if (regime === 'agroforestry-milpa') {
    if (style === 'west-african' || style === 'east-southern-african') {
      if (roll < 0.42) return { label: 'Millet', form: 'Field clearing', good: 'grain' };
      if (roll < 0.74) return { label: 'Sorghum', form: 'Field clearing', good: 'grain' };
      return { label: 'Yams', form: 'Field clearing', good: 'grain' };
    }
    if (style === 'polynesian') {
      return roll < 0.55
        ? { label: 'Taro', form: 'Garden clearing', good: 'grain' }
        : { label: 'Sweet Potato', form: 'Garden clearing', good: 'grain' };
    }
    // Mesoamerican Three Sisters milpa is historically genuine intercropping
    if (roll < 0.62) return { label: 'Maize, Beans & Squash', form: fieldForm, good: 'grain' };
    if (roll < 0.84) return { label: 'Cassava', form: fieldForm, good: 'grain' };
    return { label: 'Cotton', form: fieldForm, good: 'textiles' };
  }
  if (regime === 'irrigated-basin') {
    if (roll < 0.46) return { label: 'Emmer Wheat', form: fieldForm, good: 'grain' };
    if (roll < 0.74) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.88) return { label: 'Sesame', form: fieldForm, good: 'spices' };
    return { label: 'Cotton', form: fieldForm, good: 'textiles' };
  }
  if (isMedOrOliveClimate) {
    if (roll < 0.46) return { label: 'Durum Wheat', form: fieldForm, good: 'grain' };
    if (roll < 0.72) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.86) return { label: 'Lentils', form: fieldForm, good: 'grain' };
    return { label: 'Fallow', form: fieldForm, good: 'livestock' };
  }
  if (style === 'eastern-slavic' || style === 'norse-scandinavian' || tempC < 9.5) {
    if (roll < 0.34) return { label: 'Rye', form: fieldForm, good: 'grain' };
    if (roll < 0.58) return { label: 'Barley', form: fieldForm, good: 'grain' };
    if (roll < 0.74) return { label: 'Oats', form: fieldForm, good: 'grain' };
    if (roll < 0.84) return { label: 'Flax', form: fieldForm, good: 'textiles' };
    if (roll < 0.92) return { label: 'Buckwheat', form: fieldForm, good: 'grain' };
    return { label: 'Fallow', form: fieldForm, good: 'livestock' };
  }
  if (precipMm >= 1000 && roll > 0.78 && roll < 0.90) {
    return { label: 'Flax', form: fieldForm, good: 'textiles' };
  }
  if (roll < 0.34) return { label: 'Winter Wheat', form: fieldForm, good: 'grain' };
  if (roll < 0.56) return { label: 'Barley', form: fieldForm, good: 'grain' };
  if (roll < 0.70) return { label: 'Oats', form: fieldForm, good: 'grain' };
  if (roll < 0.80) return { label: 'Field Peas', form: fieldForm, good: 'grain' };
  if (roll < 0.90) return { label: 'Flax', form: fieldForm, good: 'textiles' };
  return { label: 'Fallow', form: fieldForm, good: 'livestock' };
}
