import {
  BIOMES,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  type Institution,
  type Polity,
  type Settlement,
} from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import {
  BIOME_SWATCH_HEX,
  buildBreadcrumbs,
  buildTerritoryViewModel,
  estimateRailServiceDurationMinutes,
  estimateRouteTravelMinutes,
  formatBuildingHeightClass,
  formatDuration,
  formatInstitutionDisplayName,
  formatRailServiceName,
  formatRuinDisplayName,
  resolvePeriUrbanProduces,
} from '../src/lib/inspector/inspector-model.js';
import { featureInspectorViewResolveUrbanCraftOutput } from '../src/lib/components/FeatureInspector.view/feature-inspector-view-resolve-urban-craft-output.js';
import type { WorldSummary } from '../src/worker/protocol.js';

function makeSettlement(overrides: Partial<Settlement> = {}): Settlement {
  return {
    id: 1,
    name: 'Aldenmere',
    cellId: 10,
    lon: 1.5,
    lat: 2.5,
    polityId: 1,
    provinceId: 10,
    municipalityId: 100,
    cultureId: 1,
    cultureShares: { 1: 1 },
    religionShares: { 1: 0.8, 2: 0.2 },
    languageShares: { 1: 0.9, 2: 0.1 },
    population: 12000,
    administrativeTier: 'capital',
    isPort: false,
    boundaryPolygon: [],
    wards: [],
    institutions: [
      {
        id: 'inst-1',
        kind: 'temple',
        scale: 'monumental',
        anchoredWardId: 'w-1',
      },
    ],
    physicalForm: {
      wallTopology: 'ring-wall',
      wallMaterial: 'stone',
      terrainFeatures: [],
      waterFeatures: [],
    },
    economy: {
      prosperity: 65,
      wealthShares: {
        elite: 0.08,
        affluent: 0.22,
        modest: 0.45,
        poor: 0.2,
        destitute: 0.05,
      },
      sectors: { administration: 0.4, 'overland-trade': 0.35 },
      production: {},
      demand: {},
      surplusDeficit: { timber: -40, grain: 25 },
      tradeThroughput: 120,
    },
    architecture: {
      primaryStyle: 'medieval-european',
      layeringMode: 'native',
    },
    pinned: false,
    ...overrides,
  } as unknown as Settlement;
}

function makeTerritoryGeography() {
  return {
    'polity:1': {
      anchorLon: 1.5,
      anchorLat: 2.5,
      bounds: { minLon: 0, minLat: 0, maxLon: 3, maxLat: 3 },
      biomes: [
        { biome: 'temperate-deciduous-forest', share: 0.65 },
        { biome: 'temperate-grassland', share: 0.35 },
      ],
      minElevM: 40,
      maxElevM: 1850,
      minTempC: 6.2,
      maxTempC: 15.8,
      meanPrecipMm: 890,
      peakSeismicHazard: 0.25,
      cellReligions: [{ id: 1, share: 1 }],
      cellLanguages: [{ id: 1, share: 1 }],
      cellCultures: [{ id: 1, share: 1 }],
    },
    'province:10': {
      anchorLon: 1.5,
      anchorLat: 2.5,
      bounds: { minLon: 0, minLat: 0, maxLon: 2, maxLat: 2 },
      biomes: [{ biome: 'temperate-grassland', share: 1 }],
      minElevM: 120,
      maxElevM: 740,
      minTempC: 9.0,
      maxTempC: 14.0,
      meanPrecipMm: 760,
      peakSeismicHazard: 0,
      cellReligions: [],
      cellLanguages: [],
      cellCultures: [],
    },
    'municipality:100': {
      anchorLon: 1.5,
      anchorLat: 2.5,
      bounds: { minLon: 1, minLat: 1, maxLon: 2, maxLat: 2 },
      biomes: [{ biome: 'temperate-deciduous-forest', share: 1 }],
      minElevM: 40,
      maxElevM: 220,
      minTempC: 12.1,
      maxTempC: 13.5,
      meanPrecipMm: 880,
      peakSeismicHazard: 0.1,
      cellReligions: [],
      cellLanguages: [],
      cellCultures: [],
    },
  };
}

function makeTestInstitution(
  id: string,
  kind: Institution['kind'],
  scale: Institution['scale'],
  opts: { anchoredWardId?: string; domain?: Institution['domain']; tag?: string } = {},
): Institution {
  return {
    id,
    kind,
    scale,
    anchoredWardId: opts.anchoredWardId ?? 'w1',
    domain: opts.domain ?? 'civic',
    distribution: 'landmark',
    fortified: false,
    pinned: false,
    tag: opts.tag,
  };
}

function makeSummary(): WorldSummary {
  const s1 = makeSettlement({ id: 1, name: 'Aldenmere', population: 12000 });
  const s2 = makeSettlement({
    id: 2,
    name: 'Oakhaven',
    administrativeTier: 'provincial',
    population: 4000,
    religionShares: { 1: 0.4, 2: 0.6 },
    economy: {
      ...s1.economy,
      prosperity: 35,
      wealthShares: { elite: 0.02, affluent: 0.1, modest: 0.4, poor: 0.38, destitute: 0.1 },
    },
  });
  const polity = {
    id: 1,
    name: 'Valenmark',
    capitalSettlementId: 1,
    officialLanguageIds: [1],
    officialReligionIds: [1],
  } as unknown as Polity;

  return {
    meta: {
      planetRadiusMeters: 6_371_000,
      bounds: { minLon: -10, minLat: -10, maxLon: 10, maxLat: 10 },
    },
    polities: [polity],
    provinces: [{ id: 10, polityId: 1, name: 'Highreach', seatSettlementId: 2, color: '#aa8844' }],
    municipalities: [{ id: 100, provinceId: 10, polityId: 1, name: 'Aldenvale', seatSettlementId: 1, color: '#778899' }],
    polityGeo: {
      1: { anchorLon: 1.5, anchorLat: 2.5, bounds: { minLon: 0, minLat: 0, maxLon: 3, maxLat: 3 } },
    },
    territoryGeography: makeTerritoryGeography(),
    cultures: [{ id: 1, name: 'Aldenic', colorHex: '#cc6644', status: 'living' }],
    religions: [
      { id: 1, name: 'Solaris', colorHex: '#e5c67b', deities: [], tenets: [] },
      { id: 2, name: 'Old Faith', colorHex: '#6c93b8', deities: [], tenets: [] },
    ],
    languages: [
      { id: 1, name: 'Common', colorHex: '#9fc08e' },
      { id: 2, name: 'High Elvish', colorHex: '#8e7968' },
    ],
    architecturalSpheres: [],
    namebaseNames: {},
    hasTectonics: true,
    volcanoes: [],
    settlements: [s1, s2],
    riverCount: 0,
    routeCount: 0,
    glyphAtlas: { width: 1, height: 1, baseFontSize: 24, glyphs: {}, alphaTexels: new Uint8Array(1) },
  } as unknown as WorldSummary;
}

function makeSampleNaturalLandmarks(): NonNullable<WorldSummary['naturalLandmarks']> {
  return [
    {
      id: 'lake-5',
      kind: 'lake',
      name: 'Mirror Lake',
      lon: 1.3,
      lat: 2.2,
      cellId: 7,
      waterbodyId: 5,
      waterbodyKind: 'freshwater-lake',
      sacredReligionId: 1,
      polityId: 1,
      provinceId: 10,
      municipalityId: 100,
      prominence: 600,
    },
    {
      id: 'peak-8',
      kind: 'peak',
      name: 'Skycrest Peak',
      lon: 1.6,
      lat: 2.4,
      cellId: 8,
      elevationMeters: 3100,
      polityId: 1,
      provinceId: 10,
      municipalityId: 100,
      prominence: 3100,
    },
    {
      id: 'forest-9',
      kind: 'forest',
      name: 'Whispering Grove',
      lon: 1.4,
      lat: 2.5,
      cellId: 9,
      sacredReligionId: 1,
      polityId: 1,
      provinceId: 10,
      municipalityId: 100,
      prominence: 450,
    },
  ];
}

function makeNatureLandmarksFixture(): WorldSummary {
  const base = makeSummary();
  const s1 = makeSettlement({
    id: 1,
    name: 'Sylva',
    population: 30_000,
    religionShares: { 1: 1 },
    institutions: [makeTestInstitution('p1', 'palace', 'monumental')],
  });
  return {
    ...base,
    religions: [
      {
        id: 1,
        name: 'Green Way',
        colorHex: '#4f9f63',
        form: 'animism',
        centerSettlementId: 1,
        deities: [],
        tenets: ['Sacred Groves'],
      } as unknown as WorldSummary['religions'][number],
    ],
    settlements: [s1],
    volcanoes: [
      {
        id: 10,
        name: 'Mount Ember',
        kind: 'stratovolcano',
        activity: 'active',
        tectonicSetting: 'subduction-arc',
        cellId: 4,
        lon: 1.0,
        lat: 2.0,
        elevationMeters: 2800,
        plateId: 1,
      },
    ],
    volcanoSacredReligionIds: { 10: [1] },
    naturalLandmarks: makeSampleNaturalLandmarks(),
    territoryGeography: {
      ...base.territoryGeography!,
      'polity:1': {
        ...base.territoryGeography!['polity:1']!,
        volcanoIds: [10],
        naturalLandmarkIds: ['lake-5', 'peak-8', 'forest-9'],
      },
    },
  };
}

function makeSpreadLandmarksSummary(): WorldSummary {
  const base = makeSummary();
  const s1 = makeSettlement({
    id: 1,
    name: 'Capital',
    population: 50_000,
    institutions: [
      makeTestInstitution('c1', 'palace', 'monumental', { anchoredWardId: 'w1' }),
      makeTestInstitution('c2', 'university', 'monumental', { anchoredWardId: 'w1' }),
      makeTestInstitution('c3', 'warehouse', 'monumental', { anchoredWardId: 'w1' }),
      makeTestInstitution('c4', 'guardhouse', 'major', { anchoredWardId: 'w1' }),
      makeTestInstitution('c5', 'arena', 'major', { anchoredWardId: 'w1' }),
    ],
  });
  const s2 = makeSettlement({
    id: 2,
    name: 'Holybrook',
    administrativeTier: 'provincial',
    population: 4_000,
    architecture: { primaryStyle: 'medieval-european', layeringMode: 'reoccupied-ruin' },
    institutions: [makeTestInstitution('h1', 'temple', 'major', { anchoredWardId: 'w2' })],
  });
  const s3 = makeSettlement({
    id: 3,
    name: 'Starwatch',
    administrativeTier: 'municipal',
    population: 2_000,
    institutions: [makeTestInstitution('st1', 'observatory', 'monumental', { anchoredWardId: 'w3' })],
  });
  return {
    ...base,
    settlements: [s1, s2, s3],
    volcanoes: [
      {
        id: 77,
        name: 'Mount Ashpeak',
        kind: 'stratovolcano',
        activity: 'active',
        tectonicSetting: 'subduction-arc',
        cellId: 5,
        lon: 1.2,
        lat: 2.1,
        elevationMeters: 3420,
        plateId: 1,
      },
    ],
    territoryGeography: {
      ...base.territoryGeography!,
      'polity:1': { ...base.territoryGeography!['polity:1']!, volcanoIds: [77] },
    },
  };
}

function makeFilteredLandmarksSummary(): WorldSummary {
  const base = makeSummary();
  const cap = makeSettlement({
    id: 1,
    name: 'Yaromna',
    population: 50_000,
    institutions: [
      makeTestInstitution('p1', 'palace', 'monumental'),
      makeTestInstitution('t1', 'temple', 'monumental', { domain: 'religious', tag: 'Weave of Kalyug' }),
    ],
  });
  const provHoly = makeSettlement({
    id: 2,
    name: 'Svetlograd',
    administrativeTier: 'provincial',
    population: 18_000,
    architecture: { primaryStyle: 'medieval-european', layeringMode: 'reoccupied-ruin', substrateCultureId: 1 },
    institutions: [
      makeTestInstitution('p2', 'palace', 'monumental'),
      makeTestInstitution('t2', 'temple', 'major', { domain: 'religious', tag: 'Weave of Kalyug' }),
    ],
  });
  const provMundane = makeSettlement({
    id: 3,
    name: 'Novodvor',
    administrativeTier: 'provincial',
    population: 12_000,
    architecture: { primaryStyle: 'medieval-european', layeringMode: 'reoccupied-ruin', substrateCultureId: 1 },
    institutions: [
      makeTestInstitution('t3', 'temple', 'major', { domain: 'religious', tag: 'Weave of Kalyug' }),
    ],
  });
  return {
    ...base,
    religions: [
      {
        id: 1,
        name: 'Weave of Kalyug',
        colorHex: '#e5c67b',
        form: 'deity',
        centerSettlementId: 1,
        holySiteSettlementIds: [2],
        deities: [],
        tenets: [],
      } as unknown as WorldSummary['religions'][number],
    ],
    settlements: [cap, provHoly, provMundane],
  };
}

describe('inspector-model', () => {
  it('defines map-matched swatch hex colors for every canonical biome', () => {
    for (const biome of BIOMES) {
      expect(BIOME_SWATCH_HEX[biome]).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('maps building heightClass 1|2|3 honestly to Low/Medium/Tall', () => {
    expect(formatBuildingHeightClass(1)).toBe('Low');
    expect(formatBuildingHeightClass(2)).toBe('Medium');
    expect(formatBuildingHeightClass(3)).toBe('Tall');
  });

  it('formats concise rail service names matching copy guidelines', () => {
    expect(formatRailServiceName({ kind: 'passenger', pattern: 'express' })).toBe('Express Passenger');
    expect(formatRailServiceName({ kind: 'passenger', pattern: 'stopping' })).toBe('Passenger');
    expect(formatRailServiceName({ kind: 'goods', pattern: 'stopping' })).toBe('Goods');
  });

  it('estimates distinct rail service journey durations accounting for stops and service type', () => {
    const express = estimateRailServiceDurationMinutes(
      { kind: 'passenger', pattern: 'express', stationIds: [1, 3, 5], totalDistanceKm: 180 },
      DEFAULT_TRAVEL_SPEEDS_KMH.rail,
    );
    const stopping = estimateRailServiceDurationMinutes(
      { kind: 'passenger', pattern: 'stopping', stationIds: [1, 2, 3, 4, 5], totalDistanceKm: 180 },
      DEFAULT_TRAVEL_SPEEDS_KMH.rail,
    );
    const goods = estimateRailServiceDurationMinutes(
      { kind: 'goods', pattern: 'stopping', stationIds: [1, 2, 3, 4, 5], totalDistanceKm: 180 },
      DEFAULT_TRAVEL_SPEEDS_KMH.rail,
    );
    expect(express).toBeLessThan(stopping);
    expect(stopping).toBeLessThan(goods);
    expect(formatDuration(95)).toBe('~1h 35m');
  });

  it('computes route travel times using configured TravelSpeedsKmh and returns null for teleportation', () => {
    const baseCoords = new Float32Array([0, 0, 1, 0]);
    const roadMins = estimateRouteTravelMinutes(
      { medium: 'land' as never, surface: 'paved-road', lengthMeters: 70_000, coordinates: baseCoords },
      DEFAULT_TRAVEL_SPEEDS_KMH,
      6_371_000,
    );
    expect(roadMins).toBe(600);
    const tpMins = estimateRouteTravelMinutes(
      { medium: 'teleportation', surface: null, lengthMeters: 70_000, coordinates: baseCoords },
      DEFAULT_TRAVEL_SPEEDS_KMH,
      6_371_000,
    );
    expect(tpMins).toBeNull();
  });

  it('aggregates territory demographics population-weighted with biomes and major landmarks', () => {
    const summary = makeSummary();
    const realm = buildTerritoryViewModel('realm', 1, summary)!;
    expect(realm.name).toBe('Valenmark');
    expect(realm.breadcrumbs).toEqual([]);
    expect(realm.population).toBe(16000);
    expect(realm.settlementCount).toBe(2);
    expect(realm.subdivisionCount).toBe(1);
    expect(realm.primaryLanguage?.name).toBe('Common');
    expect(realm.primaryReligion?.name).toBe('Solaris');
    expect(realm.dominantCulture?.name).toBe('Aldenic');
    // 12k @ 0.8 + 4k @ 0.4 => 11.2k / 16k = 0.7
    expect(realm.religions[0]!.share).toBeCloseTo(0.7, 3);
    expect(realm.biomes[0]!.biome).toBe('temperate-deciduous-forest');
    expect(realm.majorLandmarks[0]).toMatchObject({
      kind: 'institution',
      settlementName: 'Aldenmere',
    });

    const muni = buildTerritoryViewModel('municipality', 100, summary)!;
    expect(muni.breadcrumbs.map((b) => b.label)).toEqual(['Valenmark', 'Highreach']);
    expect(muni.subdivisionCount).toBeNull();
  });

  it('spreads territory landmarks across cities, excludes mundane buildings, and surfaces volcanoes & ruins', () => {
    const realm = buildTerritoryViewModel('realm', 1, makeSpreadLandmarksSummary())!;
    const labels = realm.majorLandmarks.map((l) => l.label);
    expect(labels).not.toContain('Warehouse');
    expect(labels).not.toContain('Guardhouse');
    expect(labels).toContain('Palace of Valenmark');
    expect(labels).toContain('Mount Ashpeak');
    expect(labels).toContain('Holybrook Sanctuary Ruins');
    const townNames = new Set(
      realm.majorLandmarks
        .filter((l) => l.kind === 'institution')
        .map((l) => l.settlementName),
    );
    expect(townNames).toEqual(new Set(['Capital', 'Holybrook', 'Starwatch']));
  });

  it('formats descriptive institution and ruin names to distinguish across a realm', () => {
    const yaromna = makeSettlement({
      id: 1,
      name: 'Yaromna',
      architecture: { primaryStyle: 'eastern-slavic', layeringMode: 'reoccupied-ruin', substrateCultureId: 99 },
    });
    const soborWithTag = formatInstitutionDisplayName(
      { kind: 'temple', scale: 'major', domain: 'religious', tag: 'Kalyug (Weave of Kalyug)' },
      yaromna,
    );
    expect(soborWithTag).toContain('Kalyug');
    expect(soborWithTag).not.toBe('Sobor Cathedral');

    const soborWithFallback = formatInstitutionDisplayName(
      { kind: 'temple', scale: 'major', domain: 'religious' },
      yaromna,
      { religionName: 'Weave of Kalyug' },
    );
    expect(soborWithFallback).toContain('Weave of Kalyug');

    const palace = formatInstitutionDisplayName(
      { kind: 'palace', scale: 'monumental', domain: 'civic' },
      yaromna,
      { territoryName: 'Yaromnaland' },
    );
    expect(palace).toContain('Yaromnaland');

    const uni = formatInstitutionDisplayName(
      { kind: 'university', scale: 'monumental', domain: 'education' },
      yaromna,
    );
    expect(uni).toContain('Yaromna');

    expect(formatRuinDisplayName(yaromna, 'Old Kalyug')).toBe('Old Kalyug Sanctuary Ruins');
    expect(formatRuinDisplayName(yaromna, null)).toBe('Yaromna Sanctuary Ruins');
  });

  it('filters generic provincial temples and non-seat palaces and deduplicates shared precursor ruins', () => {
    const realm = buildTerritoryViewModel('realm', 1, makeFilteredLandmarksSummary())!;
    const institutionLandmarks = realm.majorLandmarks.filter((l) => l.kind === 'institution');
    // Novodvor has only a non-holy provincial temple and a duplicate precursor ruin (lower pop than Svetlograd)
    expect(institutionLandmarks.some((l) => l.settlementName === 'Novodvor')).toBe(false);
    // Non-seat palace in Svetlograd must not appear
    expect(institutionLandmarks.some((l) => l.settlementId === 2 && l.institutionId === 'p2')).toBe(false);
    // Only one ruin for shared precursor culture
    expect(institutionLandmarks.filter((l) => l.institutionId === 'ruin-1')).toHaveLength(1);
    // Holy sites (capital center + Svetlograd see) DO appear with faith dedication
    expect(institutionLandmarks.some((l) => l.settlementId === 1 && l.institutionId === 't1' && l.label.includes('Weave of Kalyug'))).toBe(true);
    expect(institutionLandmarks.some((l) => l.settlementId === 2 && l.institutionId === 't2')).toBe(true);
  });

  it('includes lakes, peaks, and forests alongside volcanoes and prioritizes sacred groves for nature religions', () => {
    const realm = buildTerritoryViewModel('realm', 1, makeNatureLandmarksFixture())!;
    const labels = realm.majorLandmarks.map((l) => l.label);
    expect(labels).toContain('Mount Ember');
    expect(labels).toContain('Mirror Lake');
    expect(labels).toContain('Skycrest Peak');
    expect(labels).toContain('Whispering Grove');
    const sacredLake = realm.majorLandmarks.find((l) => l.kind === 'natural' && l.landmarkId === 'lake-5');
    expect(sacredLake).toMatchObject({ kind: 'natural', naturalKind: 'lake', sacred: true });
    const sacredVolcano = realm.majorLandmarks.find((l) => l.kind === 'volcano' && l.volcanoId === 10);
    expect(sacredVolcano).toMatchObject({ kind: 'volcano', sacred: true });
  });

  it('builds broad-to-narrow breadcrumb hierarchy', () => {
    const crumbs = buildBreadcrumbs({
      polity: { id: 1, name: 'Valenmark' },
      province: { id: 10, name: 'Highreach' },
      municipality: { id: 100, name: 'Aldenvale' },
      settlement: { id: 1, name: 'Aldenmere' },
      ward: { id: 'w-1', name: 'Harbor Ward' },
    });
    expect(crumbs.map((c) => c.label)).toEqual([
      'Valenmark',
      'Highreach',
      'Aldenvale',
      'Aldenmere',
      'Harbor Ward',
    ]);
  });

  it('resolves truthful peri-urban Produces labels, omits Fallow, and distinguishes Silk from Textiles', () => {
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Mulberry Grove',
        periUrbanGood: 'raw-silk',
        periUrbanProduces: 'Raw Silk',
      }),
    ).toBe('Raw Silk');
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Fallow',
        periUrbanGood: null,
        periUrbanProduces: undefined,
      }),
    ).toBeNull();
    // Even on legacy saves where a fallow field carried a stale periUrbanGood, Produces is suppressed
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Fallow',
        periUrbanGood: 'livestock',
        periUrbanProduces: undefined,
      }),
    ).toBeNull();
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Apple Orchard',
        periUrbanGood: 'fruit',
        periUrbanProduces: 'Apples',
      }),
    ).toBe('Apples');
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Wine Vineyard',
        periUrbanGood: 'fruit',
        periUrbanProduces: 'Wine Grapes',
      }),
    ).toBe('Wine Grapes');
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Hop Yard',
        periUrbanGood: null,
        periUrbanProduces: 'Hops',
      }),
    ).toBe('Hops');
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Cabbage Plots',
        periUrbanGood: null,
        periUrbanProduces: 'Cabbage',
      }),
    ).toBe('Cabbage');
    expect(
      resolvePeriUrbanProduces({
        periUrbanLabel: 'Silk Dyeworks',
        periUrbanGood: 'silk-textiles',
        periUrbanProduces: undefined,
      }),
    ).toBe('Silk Textiles');
  });

  it('surfaces Spun Silk and Silk Textiles separately from everyday Textiles in urban craft outputs', () => {
    const silkTown = makeSettlement({
      economy: {
        ...makeSettlement().economy,
        production: { 'silk-textiles': 0.4 },
      },
    });
    expect(featureInspectorViewResolveUrbanCraftOutput('tailor', silkTown)).toEqual({
      verb: 'Makes',
      wares: 'Silk Garments, Silk Cloth',
    });
    expect(featureInspectorViewResolveUrbanCraftOutput('workshop', silkTown)).toEqual({
      verb: 'Makes',
      wares: 'Spun Silk',
    });
    expect(featureInspectorViewResolveUrbanCraftOutput('manufactory', silkTown)?.wares).toContain(
      'Silk Textiles',
    );
  });
});
