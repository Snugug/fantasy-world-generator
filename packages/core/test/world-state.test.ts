import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  CANONICAL_LANDMASS_TEMPLATES,
  computeBoundsForAspect,
  createDefaultGenerationParams,
  createEmptyWorldCells,
  createWorldMeta,
  EARTH_RADIUS_METERS,
  GENERATOR_VERSION,
  LANDMASS_TEMPLATES,
  lonLatToMercatorNormalized,
  MAP_ASPECT_IDS,
  MAP_ASPECT_PRESETS,
  PIN_BIOME,
  PIN_CLIMATE,
  PIN_ELEVATION,
  PIN_POLITY,
  type Settlement,
  validateSettlementInvariants,
} from '../src/index.js';

describe('WorldCells & Settlement ontology invariants', () => {
  it('initializes typed arrays of exact cellCount and tracks pin bitmasks', () => {
    const cells = createEmptyWorldCells(128);
    expect(cells.elevationMeters.length).toBe(128);
    expect(cells.waterbodyId[0]).toBe(-1);
    expect(cells.tempMeanC.length).toBe(128);
    expect(cells.tempSeasonalityC.length).toBe(128);
    expect(cells.precipMm.length).toBe(128);
    expect(cells.runoffFlux.length).toBe(128);
    expect(cells.biomeId.length).toBe(128);
    expect(cells.polityId.length).toBe(128);
    expect(cells.provinceId.length).toBe(128);
    expect(cells.pinnedMask.length).toBe(128);

    expect(PIN_ELEVATION).toBe(1);
    expect(PIN_CLIMATE).toBe(2);
    expect(PIN_BIOME).toBe(4);
    expect(PIN_POLITY).toBe(8);

    cells.pinnedMask[5] = PIN_ELEVATION | PIN_BIOME;
    expect((cells.pinnedMask[5]! & PIN_ELEVATION) !== 0).toBe(true);
    expect((cells.pinnedMask[5]! & PIN_BIOME) !== 0).toBe(true);
    expect((cells.pinnedMask[5]! & PIN_CLIMATE) !== 0).toBe(false);
    expect((cells.pinnedMask[5]! & PIN_POLITY) !== 0).toBe(false);
  });

  it('creates default generation params, world metadata, and canonical biome & template tables', () => {
    const defaults = createDefaultGenerationParams();
    expect(defaults.targetCellCount).toBe(25_000);
    expect(defaults.template).toBe('continents');
    expect(defaults.aspectPreset).toBe('16:9');
    expect(defaults.bounds).toEqual(computeBoundsForAspect('16:9'));
    expect(defaults.polityCount).toBe(8);
    expect(defaults.settlementCount).toBe(80);
    expect(defaults.seaLevelOffsetMeters).toBe(0);
    expect(defaults.rainfallMultiplier).toBe(1.0);

    // Verify widescreen ~16:9 Web Mercator aspect ratio (1.70..1.85)
    const [mx0, myTop] = lonLatToMercatorNormalized(defaults.bounds.minLon, defaults.bounds.maxLat);
    const [mx1, myBot] = lonLatToMercatorNormalized(defaults.bounds.maxLon, defaults.bounds.minLat);
    const mercatorAspect = (mx1 - mx0) / (myBot - myTop);
    expect(mercatorAspect).toBeGreaterThanOrEqual(1.70);
    expect(mercatorAspect).toBeLessThanOrEqual(1.85);

    // Verify all 6 standard map sheet aspect presets (16:9, A4, 4:3, US Letter in landscape & portrait)
    expect(MAP_ASPECT_IDS).toEqual([
      '16:9',
      'a4-landscape',
      '4:3',
      'letter-landscape',
      'letter-portrait',
      'a4-portrait',
    ]);
    for (const preset of MAP_ASPECT_PRESETS) {
      const b = computeBoundsForAspect(preset.id);
      const [x0, yTop] = lonLatToMercatorNormalized(b.minLon, b.maxLat);
      const [x1, yBot] = lonLatToMercatorNormalized(b.maxLon, b.minLat);
      const ratio = (x1 - x0) / (yBot - yTop);
      expect(Math.abs(ratio - preset.ratio), `preset ${preset.id}`).toBeLessThan(0.01);
    }

    const portraitMeta = createWorldMeta(2026, { aspectPreset: 'a4-portrait' });
    expect(portraitMeta.params.aspectPreset).toBe('a4-portrait');
    expect(portraitMeta.bounds).toEqual(computeBoundsForAspect('a4-portrait'));

    expect(CANONICAL_LANDMASS_TEMPLATES).toEqual([
      'continents',
      'old-world',
      'pangea',
      'archipelago',
      'shattered',
      'fractious',
      'mediterranean',
      'peninsula',
      'isthmus',
      'high-island',
      'low-island',
      'volcano',
      'atoll',
      'taklamakan',
    ]);
    expect(CANONICAL_LANDMASS_TEMPLATES.length).toBe(14);
    expect(LANDMASS_TEMPLATES).toContain('continent');
    expect(LANDMASS_TEMPLATES).toContain('inland-sea');
    expect(LANDMASS_TEMPLATES.length).toBe(16);

    const meta = createWorldMeta(-1, { template: 'archipelago', targetCellCount: 4_000 });
    expect(meta.worldSeed).toBe(0xffffffff);
    expect(meta.generatorVersion).toBe(GENERATOR_VERSION);
    expect(meta.planetRadiusMeters).toBe(EARTH_RADIUS_METERS);
    expect(meta.params.template).toBe('archipelago');
    expect(meta.params.targetCellCount).toBe(4_000);
    expect(meta.bounds).toEqual(meta.params.bounds);
    expect(meta.bounds).not.toBe(meta.params.bounds);

    const customRadiusMeta = createWorldMeta(42, {}, 5_000_000);
    expect(customRadiusMeta.worldSeed).toBe(42);
    expect(customRadiusMeta.planetRadiusMeters).toBe(5_000_000);

    expect(BIOMES).toContain('ocean');
    expect(BIOMES).toContain('alpine');
    expect(BIOMES.length).toBe(15);
  });

  it('validates orthogonal settlement invariants including fortified institutions and wealth shares', () => {
    const validCity: Settlement = {
      id: 1,
      name: 'Candlehaven',
      cellId: 42,
      lon: 12.5,
      lat: 48.2,
      polityId: 1,
      citySeed: 99911,
      population: 18500,
      administrativeTier: 'capital',
      boundaryPolygon: [
        [12.49, 48.19],
        [12.51, 48.19],
        [12.51, 48.21],
        [12.49, 48.21],
        [12.49, 48.19],
      ],
      physicalForm: {
        wallTopology: 'ward-walls',
        terrainFeatures: ['bluffs', 'harbor'],
      },
      economy: {
        prosperity: 0.78,
        inequality: 0.52,
        wealthShares: {
          destitute: 0.1,
          poor: 0.35,
          modest: 0.3,
          affluent: 0.18,
          elite: 0.07,
        },
        sectors: {
          'maritime-trade': 0.4,
          scholarship: 0.35,
          administration: 0.25,
        },
      },
      institutions: [
        {
          id: 'inst-1',
          domain: 'education',
          kind: 'library',
          scale: 'monumental',
          distribution: 'compound',
          fortified: true,
          tag: 'Great Keep Archive',
          anchoredWardId: 'ward-1',
          pinned: false,
        },
        {
          id: 'inst-2',
          domain: 'religious',
          kind: 'shrine',
          scale: 'minor',
          distribution: 'dispersed',
          fortified: false,
          tag: 'Civic Household Gods',
          pinned: false,
        },
      ],
      wards: [
        {
          id: 'ward-1',
          name: 'High Archive Ward',
          landUse: 'academic',
          wealth: 'elite',
          density: 'moderate',
          enclosureRank: 2,
          institutionIds: ['inst-1'],
          pinned: false,
        },
      ],
      realizedGeometry: null,
      pinned: false,
    };

    expect(validateSettlementInvariants(validCity)).toEqual([]);

    const brokenCity: Settlement = {
      ...validCity,
      economy: {
        ...validCity.economy,
        wealthShares: { destitute: 0.5, poor: 0.5, modest: 0.5, affluent: 0, elite: 0 },
      },
    };
    expect(validateSettlementInvariants(brokenCity).length).toBeGreaterThan(0);

    const multiBrokenCity: Settlement = {
      ...validCity,
      population: 0,
      boundaryPolygon: [
        [12.49, 48.19],
        [12.51, 48.19],
        [12.49, 48.19],
      ],
      institutions: [
        {
          ...validCity.institutions[0]!,
          anchoredWardId: 'missing-ward',
        },
      ],
      wards: [
        {
          ...validCity.wards[0]!,
          institutionIds: ['missing-inst'],
        },
      ],
    };
    const multiErrors = validateSettlementInvariants(multiBrokenCity);
    expect(multiErrors).toEqual([
      'Settlement 1 has non-positive population',
      'Settlement 1 boundaryPolygon requires >= 4 points (closed ring)',
      'Institution inst-1 references unknown ward missing-ward',
      'Ward ward-1 references unknown institution missing-inst',
    ]);
  });
});
