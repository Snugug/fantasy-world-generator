import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  BIOMES,
  CANONICAL_LANDMASS_TEMPLATES,
  CLIMATE_BAND_IDS,
  computeBoundsForAspect,
  computeSettlementTechLevel,
  computeWorldBounds,
  createDefaultGenerationParams,
  createEmptyWorldCells,
  createEmptyWorldState,
  createWorldMeta,
  CULTURE_TYPES,
  decomposeAspectId,
  DEFAULT_MAP_WIDTH_KM,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  EARTH_RADIUS_METERS,
  FANTASY_ARCHITECTURAL_STYLES,
  GENERATOR_VERSION,
  getFormatLandscapeRatio,
  haversineMeters,
  HISTORICAL_ARCHITECTURAL_STYLES,
  LANDMASS_TEMPLATES,
  lonLatToMercatorNormalized,
  MANUFACTURED_TRADE_GOODS,
  MAP_ASPECT_IDS,
  MAP_ASPECT_PRESETS,
  MAP_FORMAT_IDS,
  PIN_BIOME,
  PIN_CLIMATE,
  PIN_CULTURE,
  PIN_ELEVATION,
  PIN_POLITY,
  RAW_TRADE_GOODS,
  RELIGION_FORMS,
  resolveAspectId,
  resolveInstitutionLabel,
  resolveSettlementScaleBand,
  resolveStyleDefaultWallTopology,
  SETTLEMENT_SCALE_BANDS,
  SETTLEMENT_TECH_LEVELS,
  TRADE_GOOD_SPECS,
  TRADE_GOODS,
  type ArchitecturalStyle,
  type Culture,
  type Deity,
  type EconomicSector,
  type InstitutionKind,
  type MeshGraph,
  type Namebase,
  type Polity,
  type RawTradeGood,
  type Religion,
  type Route,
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
    expect(cells.cultureId).toBeInstanceOf(Uint16Array);
    expect(cells.cultureId.length).toBe(128);
    expect(cells.pinnedMask.length).toBe(128);

    expect(PIN_ELEVATION).toBe(1);
    expect(PIN_CLIMATE).toBe(2);
    expect(PIN_BIOME).toBe(4);
    expect(PIN_POLITY).toBe(8);
    expect(PIN_CULTURE).toBe(16);

    cells.pinnedMask[5] = PIN_ELEVATION | PIN_BIOME | PIN_CULTURE;
    expect((cells.pinnedMask[5]! & PIN_ELEVATION) !== 0).toBe(true);
    expect((cells.pinnedMask[5]! & PIN_BIOME) !== 0).toBe(true);
    expect((cells.pinnedMask[5]! & PIN_CULTURE) !== 0).toBe(true);
    expect((cells.pinnedMask[5]! & PIN_CLIMATE) !== 0).toBe(false);
    expect((cells.pinnedMask[5]! & PIN_POLITY) !== 0).toBe(false);
  });

  it('creates default generation params, world metadata, and canonical biome & template tables', () => {
    const defaults = createDefaultGenerationParams();
    expect(defaults.targetCellCount).toBe(DEFAULT_TARGET_CELL_COUNT);
    expect(defaults.targetCellCount).toBe(32_000);
    expect(defaults.template).toBe('continents');
    expect(defaults.aspectPreset).toBe('16:9');
    expect(defaults.formatId).toBe('16:9');
    expect(defaults.orientation).toBe('landscape');
    expect(defaults.mapWidthKm).toBe(DEFAULT_MAP_WIDTH_KM);
    expect(defaults.climateBand).toBe('temperate');
    expect(defaults.temperatureOffsetC).toBe(0);
    expect(defaults.bounds).toEqual(
      computeWorldBounds({
        aspect: '16:9',
        mapWidthKm: DEFAULT_MAP_WIDTH_KM,
        climateBand: 'temperate',
      }),
    );
    expect(defaults.polityCount).toBe(8);
    expect(defaults.settlementCount).toBe('auto');
    expect(defaults.transportTech).toEqual({ rail: true, airship: true, teleportation: true, railTunnels: true, railMaturity: 0.5 });
    expect(defaults.seaLevelOffsetMeters).toBe(0);
    expect(defaults.rainfallMultiplier).toBe(1.0);

    // Defensive clone: mutating defaults.transportTech must not leak into DEFAULT_TRANSPORT_TECH or future calls
    defaults.transportTech.rail = false;
    expect(DEFAULT_TRANSPORT_TECH.rail).toBe(true);
    expect(createDefaultGenerationParams().transportTech.rail).toBe(true);

    const manual = createDefaultGenerationParams({
      settlementCount: 64,
      transportTech: { rail: false, airship: true, teleportation: false },
    });
    expect(manual.settlementCount).toBe(64);
    // A partial transportTech override keeps the other defaults.
    expect(manual.transportTech).toEqual({ rail: false, airship: true, teleportation: false, railTunnels: true, railMaturity: 0.5 });
    expect(createDefaultGenerationParams({ transportTech: { railMaturity: 1 } }).transportTech).toEqual({
      rail: true,
      airship: true,
      teleportation: true,
      railTunnels: true,
      railMaturity: 1,
    });

    // Verify widescreen ~16:9 Web Mercator aspect ratio (1.70..1.85)
    const [mx0, myTop] = lonLatToMercatorNormalized(defaults.bounds.minLon, defaults.bounds.maxLat);
    const [mx1, myBot] = lonLatToMercatorNormalized(defaults.bounds.maxLon, defaults.bounds.minLat);
    const mercatorAspect = (mx1 - mx0) / (myBot - myTop);
    expect(mercatorAspect).toBeGreaterThanOrEqual(1.70);
    expect(mercatorAspect).toBeLessThanOrEqual(1.85);

    // Verify all 4 formats x 2 orientations = 8 standard map sheet aspect presets
    expect(MAP_FORMAT_IDS).toEqual(['16:9', '4:3', 'a4', 'letter']);
    expect(MAP_ASPECT_IDS).toEqual([
      '16:9',
      '9:16',
      '4:3',
      '3:4',
      'a4-landscape',
      'a4-portrait',
      'letter-landscape',
      'letter-portrait',
    ]);
    for (const preset of MAP_ASPECT_PRESETS) {
      expect(resolveAspectId(preset.format, preset.orientation)).toBe(preset.id);
      expect(decomposeAspectId(preset.id)).toEqual({
        format: preset.format,
        orientation: preset.orientation,
      });
      const b = computeBoundsForAspect(preset.id);
      const [x0, yTop] = lonLatToMercatorNormalized(b.minLon, b.maxLat);
      const [x1, yBot] = lonLatToMercatorNormalized(b.maxLon, b.minLat);
      const ratio = (x1 - x0) / (yBot - yTop);
      expect(Math.abs(ratio - preset.ratio), `preset ${preset.id}`).toBeLessThan(0.01);
    }

    // Verify configurable mapWidthKm and climateBand across regional to hemispheric scales (N & S)
    expect(CLIMATE_BAND_IDS).toEqual([
      'polar',
      'subarctic',
      'temperate',
      'subtropical',
      'tropical',
      'equatorial',
      'tropical-south',
      'subtropical-south',
      'temperate-south',
      'subantarctic',
      'polar-south',
    ]);
    const southTemperateBounds = computeWorldBounds({
      aspect: '16:9',
      mapWidthKm: 3200,
      climateBand: 'temperate-south',
    });
    expect(southTemperateBounds.maxLat).toBeLessThan(-25);
    expect(southTemperateBounds.minLat).toBeLessThan(-45);
    const regionalBounds = computeWorldBounds({
      aspect: '16:9',
      mapWidthKm: 800,
      climateBand: 'equatorial',
    });
    const midLatRegional = 0.5 * (regionalBounds.minLat + regionalBounds.maxLat);
    const regionalWidthKm =
      haversineMeters(regionalBounds.minLon, midLatRegional, regionalBounds.maxLon, midLatRegional) /
      1000;
    expect(Math.abs(regionalWidthKm - 800)).toBeLessThan(15);

    const subarcticBounds = computeWorldBounds({
      aspect: '4:3',
      mapWidthKm: 6_000,
      climateBand: 'subarctic',
    });
    expect(subarcticBounds.maxLat).toBeGreaterThan(60);
    expect(subarcticBounds.maxLat).toBeLessThan(81);
    const [sx0, syTop] = lonLatToMercatorNormalized(subarcticBounds.minLon, subarcticBounds.maxLat);
    const [sx1, syBot] = lonLatToMercatorNormalized(subarcticBounds.maxLon, subarcticBounds.minLat);
    expect(Math.abs((sx1 - sx0) / (syBot - syTop) - 4 / 3)).toBeLessThan(0.01);

    const portraitMeta = createWorldMeta(2026, { formatId: 'a4', orientation: 'portrait' });
    expect(portraitMeta.params.aspectPreset).toBe('a4-portrait');
    expect(portraitMeta.params.rotationQuarterTurns).toBe(1);
    expect(portraitMeta.bounds).toEqual(
      computeWorldBounds({
        aspect: 'a4-portrait',
        mapWidthKm: DEFAULT_MAP_WIDTH_KM,
        climateBand: 'temperate',
      }),
    );

    // Verify getFormatLandscapeRatio and rotationQuarterTurns <-> orientation <-> aspectPreset consistency
    expect(getFormatLandscapeRatio('16:9')).toBeCloseTo(16 / 9, 10);
    expect(getFormatLandscapeRatio('4:3')).toBeCloseTo(4 / 3, 10);
    expect(getFormatLandscapeRatio('a4')).toBeCloseTo(Math.SQRT2, 10);
    expect(getFormatLandscapeRatio('letter')).toBeCloseTo(11 / 8.5, 10);
    expect(defaults.rotationQuarterTurns).toBe(0);

    const rot1 = createDefaultGenerationParams({ formatId: 'letter', rotationQuarterTurns: 1 });
    expect(rot1.orientation).toBe('portrait');
    expect(rot1.aspectPreset).toBe('letter-portrait');
    expect(rot1.rotationQuarterTurns).toBe(1);

    const rot2 = createDefaultGenerationParams({ formatId: '4:3', rotationQuarterTurns: 2 });
    expect(rot2.orientation).toBe('landscape');
    expect(rot2.aspectPreset).toBe('4:3');
    expect(rot2.rotationQuarterTurns).toBe(2);

    const rot3 = createDefaultGenerationParams({ aspectPreset: 'a4-landscape', rotationQuarterTurns: 3 });
    expect(rot3.formatId).toBe('a4');
    expect(rot3.orientation).toBe('portrait');
    expect(rot3.aspectPreset).toBe('a4-portrait');
    expect(rot3.rotationQuarterTurns).toBe(3);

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
      cultureId: 1,
      religionShares: { 1: 0.7, 2: 0.3 },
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
        waterFeatures: ['canal', 'artificial-lake'],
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
        production: { grain: 1.2, wool: 0.8, textiles: 0.9 },
        demand: { grain: 0.9, wool: 0.5, textiles: 0.3 },
        surplusDeficit: { grain: 0.3, wool: 0.3, textiles: 0.6 },
        tradeThroughput: 2.4,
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
        {
          id: 'inst-3',
          domain: 'civic',
          kind: 'park',
          scale: 'major',
          distribution: 'compound',
          fortified: false,
          anchoredWardId: 'ward-2',
          pinned: false,
        },
        {
          id: 'inst-4',
          domain: 'commercial',
          kind: 'inn',
          scale: 'standard',
          distribution: 'portal',
          fortified: false,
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
        {
          id: 'ward-2',
          name: 'Royal Gardens',
          landUse: 'parkland',
          wealth: 'affluent',
          density: 'sparse',
          enclosureRank: 1,
          institutionIds: ['inst-3'],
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

    // religionShares invariants
    const unseededReligionCity: Settlement = { ...validCity, religionShares: {} };
    expect(validateSettlementInvariants(unseededReligionCity)).toEqual([]);
    expect(validateSettlementInvariants(unseededReligionCity, { requireReligionShares: true })).toEqual([
      'Settlement 1 has empty religionShares',
    ]);

    const badReligionSumCity: Settlement = {
      ...validCity,
      religionShares: { 1: 0.7, 2: 0.5 },
    };
    expect(validateSettlementInvariants(badReligionSumCity)).toContain(
      'Settlement 1 religionShares sum to 1.2, expected 1.0',
    );

    const negativeReligionCity: Settlement = {
      ...validCity,
      religionShares: { 1: 1.1, 2: -0.1 },
    };
    expect(validateSettlementInvariants(negativeReligionCity)).toContain(
      'Settlement 1 has invalid religion share for religion 2: -0.1',
    );

    // SettlementEconomy invariants
    const badEconomyCity: Settlement = {
      ...validCity,
      economy: {
        ...validCity.economy,
        tradeThroughput: -0.5,
        production: { grain: -1 },
        demand: { wool: -0.2 },
        surplusDeficit: { grain: 99 },
      },
    };
    const econErrors = validateSettlementInvariants(badEconomyCity);
    expect(econErrors).toContain('Settlement 1 has invalid tradeThroughput: -0.5');
    expect(econErrors).toContain('Settlement 1 has invalid production for grain: -1');
    expect(econErrors).toContain('Settlement 1 has invalid demand for wool: -0.2');

    const badBalanceCity: Settlement = {
      ...validCity,
      economy: {
        ...validCity.economy,
        production: { grain: 2.0 },
        demand: { grain: 0.5 },
        surplusDeficit: { grain: 0.2 },
      },
    };
    expect(validateSettlementInvariants(badBalanceCity)).toContain(
      'Settlement 1 surplusDeficit for grain is 0.2, expected 1.5',
    );
  });

  it('defines all 18 historical + 9 fantasy architectural styles (27 total), 7 culture types, and Culture/Polity extensions', () => {
    expect(HISTORICAL_ARCHITECTURAL_STYLES.length).toBe(18);
    expect(FANTASY_ARCHITECTURAL_STYLES).toEqual([
      'subterranean-hold',
      'hillside-burrow',
      'sylvan-canopy',
      'xianxia-celestial',
      'naga-amphibious',
      'cyclopean-primordial',
      'insectoid-hive',
      'living-flora',
      'clockwork-automaton',
    ]);
    expect(FANTASY_ARCHITECTURAL_STYLES.length).toBe(9);
    expect(ARCHITECTURAL_STYLES).toEqual([
      'greco-roman',
      'medieval-european',
      'norse-scandinavian',
      'eastern-slavic',
      'islamic-persianate',
      'egyptian-mesopotamian',
      'south-asian',
      'southeast-asian',
      'east-asian',
      'nomadic',
      'west-african',
      'east-southern-african',
      'mississippian',
      'puebloan',
      'central-mexican',
      'maya',
      'andean',
      'polynesian',
      'subterranean-hold',
      'hillside-burrow',
      'sylvan-canopy',
      'xianxia-celestial',
      'naga-amphibious',
      'cyclopean-primordial',
      'insectoid-hive',
      'living-flora',
      'clockwork-automaton',
    ]);
    expect(ARCHITECTURAL_STYLES.length).toBe(27);

    expect(CULTURE_TYPES).toEqual([
      'naval',
      'highland',
      'river',
      'lake',
      'nomadic',
      'hunting',
      'generic',
    ]);

    const styleSample: ArchitecturalStyle = 'andean';
    const culture: Culture = {
      id: 1,
      name: 'Qullqa Highlanders',
      namebaseId: 'andean-quechua',
      architecturalStyle: styleSample,
      cultureType: 'highland',
      expansionism: 1.4,
      colorHex: '#b45309',
      originCellId: 24,
      pinned: false,
    };
    const polity: Polity = {
      id: 1,
      name: 'Tawantinsuyu',
      colorHex: '#b45309',
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime: 'monarchy',
      capitalSettlementId: 1,
      dominantCultureId: culture.id,
      stateReligionId: 1,
      pinned: false,
    };
    expect(polity.dominantCultureId).toBe(1);
    expect(polity.stateReligionId).toBe(1);
  });

  it('supports Namebase rules and Religion/Deity schemas', () => {
    expect(RELIGION_FORMS).toEqual([
      'polytheism',
      'monotheism',
      'dualism',
      'pantheism',
      'non-theism',
    ]);

    const namebase: Namebase = {
      id: 'norse',
      name: 'Norse-Scandinavian',
      architecturalStyleHint: 'norse-scandinavian',
      words: ['heim', 'fjord', 'vik', 'holm', 'borg', 'stad'],
      minLength: 4,
      maxLength: 12,
      repeatableLetters: 'lnsr',
      stateSuffixRules: [
        { suffix: 'land', weight: 3, regimes: ['monarchy'] },
        { suffix: 'mark', weight: 2 },
      ],
      regimeTitles: {
        monarchy: ['Kingdom', 'High Jarldom'],
        confederation: ['Thing League'],
      },
    };
    expect(namebase.stateSuffixRules.length).toBe(2);

    const deity: Deity = {
      id: 'deity-1',
      name: 'Valkyr',
      epithet: 'Watcher of the Ice-Firth',
      sphere: 'winter & seafaring',
      rank: 'supreme',
    };
    const religion: Religion = {
      id: 1,
      name: 'Sea-Hearth Faith',
      form: 'polytheism',
      deities: [deity],
      centerSettlementId: 1,
      originCultureId: 1,
      expansionism: 1.2,
      colorHex: '#2563eb',
      isCult: false,
      pinned: false,
    };
    expect(religion.deities[0]!.rank).toBe('supreme');
  });

  it('computes derived SettlementTechLevel across all 7 tiers and accepts all 48 normalized institutions', () => {
    expect(SETTLEMENT_TECH_LEVELS).toEqual([
      'agrarian',
      'craft-guild',
      'scholarly',
      'arcane',
      'industrial',
      'aeronautical',
      'arcane-nexus',
    ]);

    const normalizedKinds: InstitutionKind[] = [
      // Civic (18)
      'palace',
      'parliament',
      'town-hall',
      'chancellery',
      'courthouse',
      'treasury',
      'mint',
      'embassy',
      'prison',
      'granary',
      'park',
      'garden',
      'plaza',
      'racecourse',
      'arena',
      'theater',
      'bathhouse',
      'waterworks',
      // Military (5)
      'guardhouse',
      'barracks',
      'armory',
      'naval-yard',
      'citadel',
      // Religious (4)
      'shrine',
      'temple',
      'monastery',
      'necropolis',
      // Education (8)
      'school',
      'scriptorium',
      'library',
      'archive',
      'academy',
      'university',
      'observatory',
      'arcane-spire',
      // Commercial (13)
      'market',
      'guildhall',
      'bank',
      'customs-house',
      'warehouse',
      'caravanserai',
      'harbor',
      'tavern',
      'inn',
      'manufactory',
      'rail-station',
      'skyport',
      'teleportation-circle',
    ];
    expect(normalizedKinds.length).toBe(48);

    expect(computeSettlementTechLevel([])).toBe('agrarian');
    expect(
      computeSettlementTechLevel([
        { kind: 'shrine' },
        { kind: 'racecourse' },
        { kind: 'arena' },
        { kind: 'theater' },
        { kind: 'bathhouse' },
        { kind: 'plaza' },
        { kind: 'tavern' },
        { kind: 'inn' },
      ]),
    ).toBe('agrarian');

    // manufactory alone is proto-industrial craft-guild, NOT rail-era industrial
    expect(computeSettlementTechLevel([{ kind: 'manufactory' }])).toBe('craft-guild');
    expect(computeSettlementTechLevel([{ kind: 'guildhall' }])).toBe('craft-guild');
    expect(computeSettlementTechLevel([{ kind: 'waterworks' }])).toBe('craft-guild');
    expect(computeSettlementTechLevel([{ kind: 'caravanserai' }])).toBe('craft-guild');

    expect(computeSettlementTechLevel([{ kind: 'university' }])).toBe('scholarly');
    expect(computeSettlementTechLevel([{ kind: 'academy' }])).toBe('scholarly');
    expect(computeSettlementTechLevel([{ kind: 'observatory' }])).toBe('scholarly');
    expect(computeSettlementTechLevel([{ kind: 'archive' }])).toBe('scholarly');

    expect(
      computeSettlementTechLevel([{ kind: 'university' }, { kind: 'arcane-spire' }]),
    ).toBe('arcane');

    expect(
      computeSettlementTechLevel([
        { kind: 'university' },
        { kind: 'arcane-spire' },
        { kind: 'rail-station' },
      ]),
    ).toBe('industrial');

    expect(
      computeSettlementTechLevel([{ kind: 'rail-station' }, { kind: 'skyport' }]),
    ).toBe('aeronautical');

    expect(
      computeSettlementTechLevel([
        { kind: 'rail-station' },
        { kind: 'skyport' },
        { kind: 'teleportation-circle' },
      ]),
    ).toBe('arcane-nexus');
  });

  it('resolves settlement scale bands, style default walls, and localized institution labels across sizes', () => {
    expect(SETTLEMENT_SCALE_BANDS).toEqual(['village', 'town', 'city', 'metropolis']);

    expect(resolveSettlementScaleBand(450)).toBe('village');
    expect(resolveSettlementScaleBand(3_500)).toBe('town');
    expect(resolveSettlementScaleBand(14_000)).toBe('city');
    expect(resolveSettlementScaleBand(36_000)).toBe('metropolis');

    // Villages across all 27 styles default to unwalled
    for (const style of ARCHITECTURAL_STYLES) {
      expect(resolveStyleDefaultWallTopology(style, 'village')).toBe('unwalled');
    }

    // Forest-garden Maya, Polynesian & organic/sylvan/burrow/naga styles stay unwalled at metropolis scale
    expect(resolveStyleDefaultWallTopology('maya', 'metropolis', { administrativeTier: 'capital' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('polynesian', 'metropolis', { administrativeTier: 'capital' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('hillside-burrow', 'metropolis')).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('sylvan-canopy', 'metropolis')).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('naga-amphibious', 'metropolis')).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('living-flora', 'town')).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('living-flora', 'city')).toBe('ring-wall');
    expect(resolveStyleDefaultWallTopology('insectoid-hive', 'town')).toBe('ring-wall');
    expect(resolveStyleDefaultWallTopology('insectoid-hive', 'metropolis')).toBe('concentric-rings');
    expect(resolveStyleDefaultWallTopology('clockwork-automaton', 'town')).toBe('ring-wall');
    expect(resolveStyleDefaultWallTopology('clockwork-automaton', 'metropolis')).toBe('concentric-rings');
    expect(resolveStyleDefaultWallTopology('subterranean-hold', 'city')).toBe('ward-walls');
    expect(resolveStyleDefaultWallTopology('xianxia-celestial', 'city')).toBe('ward-walls');
    expect(resolveStyleDefaultWallTopology('cyclopean-primordial', 'metropolis')).toBe('concentric-rings');

    // Nomadic settlements only gain ward-walls (baliq core) as capital city/metropolis
    expect(resolveStyleDefaultWallTopology('nomadic', 'town')).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('nomadic', 'city', { administrativeTier: 'none' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('nomadic', 'city', { administrativeTier: 'capital' })).toBe('ward-walls');

    // Peaceful non-seat towns default to unwalled (unless bluffs/puebloan) while cities/metropolises fortify
    expect(resolveStyleDefaultWallTopology('central-mexican', 'town', { administrativeTier: 'none' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('greco-roman', 'town', { administrativeTier: 'none' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('greco-roman', 'town', { administrativeTier: 'municipal' })).toBe('ring-wall');
    expect(resolveStyleDefaultWallTopology('greco-roman', 'city')).toBe('ring-wall');
    expect(resolveStyleDefaultWallTopology('medieval-european', 'metropolis')).toBe('concentric-rings');
    expect(resolveStyleDefaultWallTopology('puebloan', 'town')).toBe('ring-wall');

    // Cross-cultural entertainment, hydraulic & fortification labels
    expect(resolveInstitutionLabel('racecourse', 'greco-roman')).toBe('Circus / Hippodrome');
    expect(resolveInstitutionLabel('racecourse', 'islamic-persianate')).toBe('Polo Maidan');
    expect(resolveInstitutionLabel('racecourse', 'medieval-european')).toBe('Tournament Lists');
    expect(resolveInstitutionLabel('racecourse', 'southeast-asian')).toBe('Elephant Terrace');
    expect(resolveInstitutionLabel('racecourse', 'east-asian')).toBe('Imperial Jiju Polo Field');
    expect(resolveInstitutionLabel('arena', 'greco-roman')).toBe('Amphitheater');
    expect(resolveInstitutionLabel('arena', 'central-mexican')).toBe('Tlachtli Ball-Court');
    expect(resolveInstitutionLabel('arena', 'maya')).toBe('Pitz Ball-Court');
    expect(resolveInstitutionLabel('arena', 'south-asian')).toBe('Akhara Wrestling Arena');
    expect(resolveInstitutionLabel('theater', 'east-asian')).toBe('Wazi & Goulan Playhouses');
    expect(resolveInstitutionLabel('theater', 'south-asian')).toBe('Rangamandapa Pavilion');
    expect(resolveInstitutionLabel('bathhouse', 'islamic-persianate')).toBe('Hammam');
    expect(resolveInstitutionLabel('bathhouse', 'central-mexican')).toBe('Temazcal');
    expect(resolveInstitutionLabel('waterworks', 'greco-roman')).toBe('Arcade Aqueduct');
    expect(resolveInstitutionLabel('waterworks', 'maya')).toBe('Aguada Reservoir');
    expect(resolveInstitutionLabel('citadel', 'eastern-slavic')).toBe('Detinets Kremlin');

    // Scale-sensitive sacred monument labels
    expect(resolveInstitutionLabel('shrine', 'medieval-european', 'minor')).toBe('Wayside Chapel');
    expect(resolveInstitutionLabel('temple', 'medieval-european', 'standard')).toBe('Parish Church');
    expect(resolveInstitutionLabel('temple', 'medieval-european', 'major')).toBe('Cathedral');
    expect(resolveInstitutionLabel('shrine', 'puebloan', 'minor')).toBe('Clan Kiva');
    expect(resolveInstitutionLabel('temple', 'puebloan', 'monumental')).toBe('Great Kiva');
    expect(resolveInstitutionLabel('shrine', 'polynesian', 'minor')).toBe('Family Marae');
    expect(resolveInstitutionLabel('temple', 'polynesian', 'major')).toBe('Tapu Marae / Heiau');

    // Fantasy & non-human style labels (including insectoid-hive, living-flora & clockwork-automaton)
    expect(resolveInstitutionLabel('temple', 'subterranean-hold', 'monumental')).toBe('Ancestral Greatvault Temple');
    expect(resolveInstitutionLabel('plaza', 'hillside-burrow')).toBe('Shire Party Field');
    expect(resolveInstitutionLabel('palace', 'sylvan-canopy')).toBe('Patriarch Canopy Crown-Hall');
    expect(resolveInstitutionLabel('plaza', 'xianxia-celestial')).toBe('Eight-Trigram Bagua Terrace');
    expect(resolveInstitutionLabel('harbor', 'naga-amphibious')).toBe('Submerged Tidal Pens');
    expect(resolveInstitutionLabel('temple', 'cyclopean-primordial', 'major')).toBe('Titan Brass Ziggurat');
    expect(resolveInstitutionLabel('temple', 'insectoid-hive', 'major')).toBe('Queen Spire Cathedral');
    expect(resolveInstitutionLabel('granary', 'insectoid-hive')).toBe('Fungus-Garden Silos');
    expect(resolveInstitutionLabel('temple', 'living-flora', 'major')).toBe('World-Root Conservatory');
    expect(resolveInstitutionLabel('racecourse', 'living-flora')).toBe('Pollinator Glideway');
    expect(resolveInstitutionLabel('temple', 'clockwork-automaton', 'major')).toBe('Prime Clockwork Cathedral');
    expect(resolveInstitutionLabel('palace', 'clockwork-automaton')).toBe('Prime Directive Core');
    expect(resolveInstitutionLabel('plaza', 'clockwork-automaton')).toBe('Central Gear-Hub Concourse');
  });

  it('defines 9 raw and 7 manufactured trade goods with valid input and sector metadata', () => {
    expect(RAW_TRADE_GOODS).toEqual([
      'grain',
      'fish',
      'livestock',
      'salt',
      'timber',
      'stone',
      'ore',
      'wool',
      'spices',
    ]);
    expect(MANUFACTURED_TRADE_GOODS).toEqual([
      'textiles',
      'metalware',
      'pottery',
      'leatherwork',
      'spirits',
      'glassware',
      'paper',
    ]);
    expect(TRADE_GOODS.length).toBe(16);

    const rawSet = new Set<RawTradeGood>(RAW_TRADE_GOODS);
    const validSectors = new Set<EconomicSector>([
      'crop-farming',
      'livestock',
      'fishing',
      'forestry',
      'mining',
      'quarrying',
      'craftwork',
      'metallurgy',
      'textiles',
      'shipbuilding',
      'masonry',
      'overland-trade',
      'maritime-trade',
      'administration',
      'finance',
      'pilgrimage',
      'scholarship',
      'garrison',
    ]);

    for (const good of TRADE_GOODS) {
      const spec = TRADE_GOOD_SPECS[good];
      expect(spec.id).toBe(good);
      expect(validSectors.has(spec.primarySector)).toBe(true);
      for (const input of spec.inputs) {
        expect(rawSet.has(input)).toBe(true);
      }
      if (spec.category === 'raw') {
        expect(spec.inputs).toEqual([]);
      }
    }
  });

  it('initializes empty WorldState without Wave-4 POI or heraldry fields', () => {
    const meta = createWorldMeta(1234);
    const dummyMesh: MeshGraph = {
      cellCount: 4,
      vertexCount: 4,
      cellLon: new Float32Array(4),
      cellLat: new Float32Array(4),
      vertexLon: new Float32Array(4),
      vertexLat: new Float32Array(4),
      cellVertexOffsets: new Uint32Array(5),
      cellVertexIds: new Uint32Array(0),
      cellNeighborOffsets: new Uint32Array(5),
      cellNeighborIds: new Uint32Array(0),
      cellBoundaryFlags: new Uint8Array(4),
    };
    const state = createEmptyWorldState(meta, dummyMesh);
    expect(state.cells.cultureId.length).toBe(4);
    expect(state.cultures).toEqual([]);
    expect(state.religions).toEqual([]);
    expect(state.namebases).toEqual([]);
    expect(state.polities).toEqual([]);
    expect(state.settlements).toEqual([]);
    expect(state.routes).toEqual([]);
    expect('pois' in state).toBe(false);
  });
});
