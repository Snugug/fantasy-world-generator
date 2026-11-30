// `createStubSettlement`.
import { type AdministrativeTier, deriveSeed, type Settlement } from '@fantasy-maps/core';

export function createStubSettlement(
  id: number,
  name: string,
  cellId: number,
  lon: number,
  lat: number,
  polityId: number,
  cultureId: number,
  worldSeed: number,
  administrativeTier: AdministrativeTier,
): Settlement {
  return {
    id,
    name,
    cellId,
    lon,
    lat,
    polityId,
    provinceId: 0,
    municipalityId: 0,
    cultureId,
    cultureShares: {},
    religionShares: {},
    languageShares: {},
    citySeed: deriveSeed(worldSeed, `settlement:${id}`),
    population: 500,
    administrativeTier,
    boundaryPolygon: [],
    physicalForm: { wallTopology: 'unwalled', terrainFeatures: [], waterFeatures: [] },
    economy: {
      prosperity: 0.5,
      inequality: 0.25,
      wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 },
      sectors: {},
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: 0,
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  };
}
