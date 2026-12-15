// Expected values come from the design spec
// (docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md: settlement
// rules in section 4, scale bands and wall rules in section 10.3, tech level in section 10.7),
// from paper and screen proportions, and from great-circle distance, not from the code.
// If one fails, fix the code or change the spec first. Do not edit a value to match the output.
import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  CULTURE_PALETTE,
  CULTURE_PALETTE_RGB,
  CULTURE_STATUSES,
  DEFAULT_WORLD_TONE,
  LANDMASS_TEMPLATES,
  LANGUAGE_KINDS,
  LANGUAGE_PALETTE,
  LANGUAGE_PALETTE_RGB,
  LANGUAGE_STATUSES,
  MAX_MAP_WIDTH_KM,
  MIN_MAP_WIDTH_KM,
  PIN_BIOME,
  PIN_CLIMATE,
  PIN_CULTURE,
  PIN_ELEVATION,
  PIN_LANGUAGE,
  PIN_MUNICIPALITY,
  PIN_POLITY,
  PIN_PROVINCE,
  PIN_RELIGION,
  POLITY_FILL_PALETTE_RGB,
  RELIGION_EXCLUSIVITIES,
  RELIGION_FORMS,
  RELIGION_ORIGIN_KINDS,
  RELIGION_OUTREACHES,
  RELIGION_PALETTE,
  RELIGION_PALETTE_RGB,
  SACRED_FIGURE_KINDS,
  SUBDIVISION_TINT_COUNT,
  SUBDIVISION_TINT_SHIFTS_RGB,
  WORLD_TONES,
  computeBoundsForAspect,
  computeSettlementTechLevel,
  computeWorldBounds,
  createDefaultGenerationParams,
  createEmptyWorldCells,
  createEmptyWorldState,
  createWorldMeta,
  deriveSubdivisionColorHex,
  getDefaultMapWidthKmForTemplate,
  getStylesForTone,
  haversineMeters,
  isLivingCulture,
  lonLatToMercatorNormalized,
  resolveInstitutionLabel,
  resolveLandmarkPalimpsestStyle,
  resolveSettlementScaleBand,
  resolveStyleDefaultWallTopology,
  validateSettlementInvariants,
  type GeoBounds,
  type InstitutionKind,
  type Language,
  type MapAspectId,
  type MeshGraph,
  type Religion,
  type Settlement,
  type SettlementArchitecture,
} from '../src/index.js';

/** Width divided by height of a map sheet as drawn (Web Mercator). */
function sheetRatio(b: GeoBounds): number {
  const [x0, yTop] = lonLatToMercatorNormalized(b.minLon, b.maxLat);
  const [x1, yBot] = lonLatToMercatorNormalized(b.maxLon, b.minLat);
  return (x1 - x0) / (yBot - yTop);
}

describe('map sheet shape, size and position', () => {
  it.each<[MapAspectId, number]>([
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['4:3', 4 / 3],
    ['3:4', 3 / 4],
    ['a4-landscape', 297 / 210],
    ['a4-portrait', 210 / 297],
    ['letter-landscape', 11 / 8.5],
    ['letter-portrait', 8.5 / 11],
  ])('a %s sheet is drawn with that width-to-height ratio', (aspect, ratio) => {
    expect(Math.abs(sheetRatio(computeBoundsForAspect(aspect)) - ratio)).toBeLessThan(0.01);
  });

  it('the map width asked for is the ground distance across the middle of the map', () => {
    const b = computeWorldBounds({ aspect: '16:9', mapWidthKm: 800, climateBand: 'equatorial' });
    const midLat = 0.5 * (b.minLat + b.maxLat);
    const widthKm = haversineMeters(b.minLon, midLat, b.maxLon, midLat) / 1000;
    expect(Math.abs(widthKm - 800)).toBeLessThan(15);
  });

  it('a southern temperate map lies wholly in the southern mid-latitudes', () => {
    const b = computeWorldBounds({ aspect: '16:9', mapWidthKm: 3200, climateBand: 'temperate-south' });
    expect(b.maxLat).toBeLessThan(-25);
    expect(b.minLat).toBeLessThan(-45);
  });

  it('a very wide subarctic map stays below the pole and keeps its sheet ratio', () => {
    const b = computeWorldBounds({ aspect: '4:3', mapWidthKm: 6_000, climateBand: 'subarctic' });
    expect(b.maxLat).toBeGreaterThan(60);
    expect(b.maxLat).toBeLessThan(81);
    expect(Math.abs(sheetRatio(b) - 4 / 3)).toBeLessThan(0.01);
  });

  it.each([
    [1, 'letter', 'portrait', 'letter-portrait'],
    [2, '4:3', 'landscape', '4:3'],
    [3, 'a4', 'portrait', 'a4-portrait'],
  ] as const)(
    '%i quarter turn(s) of a %s sheet leave it %s',
    (rotationQuarterTurns, formatId, orientation, aspectPreset) => {
      const params = createDefaultGenerationParams({ formatId, rotationQuarterTurns });
      expect(params.orientation).toBe(orientation);
      expect(params.aspectPreset).toBe(aspectPreset);
    },
  );

  it('asking for a portrait sheet records one quarter turn', () => {
    const meta = createWorldMeta(2026, { formatId: 'a4', orientation: 'portrait' });
    expect(meta.params.rotationQuarterTurns).toBe(1);
    expect(meta.params.aspectPreset).toBe('a4-portrait');
  });

  it('automatically selects a realistic physical width for every landmass template', () => {
    for (const tpl of LANDMASS_TEMPLATES) {
      const widthKm = getDefaultMapWidthKmForTemplate(tpl);
      expect(widthKm, tpl).toBeGreaterThanOrEqual(MIN_MAP_WIDTH_KM);
      expect(widthKm, tpl).toBeLessThanOrEqual(MAX_MAP_WIDTH_KM);
      const params = createDefaultGenerationParams({ template: tpl });
      expect(params.mapWidthKm, tpl).toBe(widthKm);
    }
    expect(getDefaultMapWidthKmForTemplate('pangea')).toBeGreaterThan(
      getDefaultMapWidthKmForTemplate('continents'),
    );
    expect(getDefaultMapWidthKmForTemplate('continents')).toBeGreaterThan(
      getDefaultMapWidthKmForTemplate('mediterranean'),
    );
    expect(getDefaultMapWidthKmForTemplate('mediterranean')).toBeGreaterThan(
      getDefaultMapWidthKmForTemplate('archipelago'),
    );
    expect(getDefaultMapWidthKmForTemplate('archipelago')).toBeGreaterThan(
      getDefaultMapWidthKmForTemplate('high-island'),
    );
    expect(getDefaultMapWidthKmForTemplate('high-island')).toBeGreaterThan(
      getDefaultMapWidthKmForTemplate('atoll'),
    );
    // Explicit override (e.g. saved worlds / rescale tests) still wins over template default.
    expect(createDefaultGenerationParams({ template: 'atoll', mapWidthKm: 2400 }).mapWidthKm).toBe(2400);
  });
});

describe('generation parameters', () => {
  it('editing the transport settings of one world does not change the defaults of the next', () => {
    const first = createDefaultGenerationParams();
    first.transportTech.rail = false;
    expect(createDefaultGenerationParams().transportTech.rail).toBe(true);
  });

  it('turning off one transport technology leaves the others at their defaults', () => {
    const defaults = createDefaultGenerationParams().transportTech;
    const params = createDefaultGenerationParams({ transportTech: { rail: false } });
    expect(params.transportTech).toEqual({ ...defaults, rail: false });
  });

  it('a negative world seed is stored as its unsigned 32-bit value', () => {
    expect(createWorldMeta(-1).worldSeed).toBe(0xffffffff);
  });

  it("a world's bounds are a copy, so editing them does not edit the generation parameters", () => {
    const meta = createWorldMeta(7);
    meta.bounds.minLon = 999;
    expect(meta.params.bounds.minLon).not.toBe(999);
  });
});

const validCity: Settlement = {
  id: 1,
  name: 'Candlehaven',
  cellId: 42,
  lon: 12.5,
  lat: 48.2,
  polityId: 1,
  cultureId: 1,
  religionShares: { 1: 0.7, 2: 0.3 },
  languageShares: { 1: 0.8, 2: 0.2 },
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
    wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.3, affluent: 0.18, elite: 0.07 },
    sectors: { 'maritime-trade': 0.4, scholarship: 0.35, administration: 0.25 },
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

const withEconomy = (patch: Partial<Settlement['economy']>): Settlement => ({
  ...validCity,
  economy: { ...validCity.economy, ...patch },
});

describe('settlement rules', () => {
  it('a settlement that follows every rule has no errors', () => {
    expect(validateSettlementInvariants(validCity)).toEqual([]);
  });

  it.each<[string, Settlement, RegExp]>([
    ['has no people', { ...validCity, population: 0 }, /population/],
    [
      'has a boundary that is not a closed ring of at least four points',
      { ...validCity, boundaryPolygon: validCity.boundaryPolygon.slice(0, 3) },
      /boundaryPolygon/,
    ],
    [
      'has wealth shares that do not add up to 1',
      withEconomy({ wealthShares: { destitute: 0.5, poor: 0.5, modest: 0.5, affluent: 0, elite: 0 } }),
      /wealthShares/,
    ],
    ['has religion shares that do not add up to 1', { ...validCity, religionShares: { 1: 0.7, 2: 0.5 } }, /religionShares sum/],
    ['has negative trade throughput', withEconomy({ tradeThroughput: -0.5 }), /tradeThroughput/],
    ['produces a negative amount of a good', withEconomy({ production: { grain: -1 }, demand: {}, surplusDeficit: {} }), /production for grain/],
    ['demands a negative amount of a good', withEconomy({ production: {}, demand: { wool: -0.2 }, surplusDeficit: {} }), /demand for wool/],
    [
      'has an institution anchored to a ward it does not have',
      { ...validCity, institutions: [{ ...validCity.institutions[0]!, anchoredWardId: 'missing-ward' }] },
      /missing-ward/,
    ],
    [
      'has a ward listing an institution it does not have',
      { ...validCity, wards: [{ ...validCity.wards[0]!, institutionIds: ['missing-inst'] }] },
      /missing-inst/,
    ],
  ])('a settlement that %s gets exactly one error, naming the problem', (_defect, settlement, problem) => {
    const errors = validateSettlementInvariants(settlement);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(problem);
  });

  it('a negative religion share is reported even when the shares add up to 1', () => {
    const errors = validateSettlementInvariants({ ...validCity, religionShares: { 1: 1.1, 2: -0.1 } });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/religion 2/);
  });

  it('a trade balance must be production minus demand: 2.0 made and 0.5 used cannot leave 0.2', () => {
    const errors = validateSettlementInvariants(
      withEconomy({ production: { grain: 2.0 }, demand: { grain: 0.5 }, surplusDeficit: { grain: 0.2 } }),
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/expected 1\.5/);
  });

  it('a settlement with no religion shares yet is valid until religions are required', () => {
    const unseeded: Settlement = { ...validCity, religionShares: {} };
    expect(validateSettlementInvariants(unseeded)).toEqual([]);
    expect(validateSettlementInvariants(unseeded, { requireReligionShares: true })).toHaveLength(1);
  });

  it('validates languageShares sum, non-negativity, and optional requirement', () => {
    expect(
      validateSettlementInvariants({ ...validCity, languageShares: { 1: 0.6, 2: 0.4 } }),
    ).toEqual([]);
    const badSum = validateSettlementInvariants({ ...validCity, languageShares: { 1: 0.7, 2: 0.5 } });
    expect(badSum).toHaveLength(1);
    expect(badSum[0]).toMatch(/languageShares sum/);

    const negShare = validateSettlementInvariants({ ...validCity, languageShares: { 1: 1.1, 2: -0.1 } });
    expect(negShare).toHaveLength(1);
    expect(negShare[0]).toMatch(/language 2/);

    const unseeded: Settlement = { ...validCity, languageShares: {} };
    expect(validateSettlementInvariants(unseeded)).toEqual([]);
    expect(validateSettlementInvariants(unseeded, { requireLanguageShares: true })).toHaveLength(1);
  });
});

describe('tech level from institutions', () => {
  const kinds = (...list: InstitutionKind[]) => list.map((kind) => ({ kind }));

  it.each([
    ['no institutions', kinds(), 'agrarian'],
    ['only shrines, taverns, arenas and the like', kinds('shrine', 'racecourse', 'arena', 'theater', 'bathhouse', 'plaza', 'tavern', 'inn'), 'agrarian'],
    // A manufactory alone is craft work, not the rail age.
    ['a manufactory', kinds('manufactory'), 'craft-guild'],
    ['a university', kinds('university'), 'scholarly'],
    ['a university and an arcane spire', kinds('university', 'arcane-spire'), 'arcane'],
    ['a rail station beside a university and an arcane spire', kinds('university', 'arcane-spire', 'rail-station'), 'industrial'],
    ['a skyport beside a rail station', kinds('rail-station', 'skyport'), 'aeronautical'],
    ['a teleportation circle beside a skyport and a rail station', kinds('rail-station', 'skyport', 'teleportation-circle'), 'arcane-nexus'],
  ] as const)('a settlement with %s is %s: the most advanced institution decides', (_label, institutions, level) => {
    expect(computeSettlementTechLevel(institutions)).toBe(level);
  });
});

describe('settlement size bands and default walls', () => {
  it.each([
    [450, 'village'],
    [3_500, 'town'],
    [14_000, 'city'],
    [36_000, 'metropolis'],
  ] as const)('%i people make a %s', (population, band) => {
    expect(resolveSettlementScaleBand(population)).toBe(band);
  });

  it.each(ARCHITECTURAL_STYLES)('a %s village has no walls', (style) => {
    expect(resolveStyleDefaultWallTopology(style, 'village')).toBe('unwalled');
  });

  it.each(['maya', 'polynesian', 'hillside-burrow', 'sylvan-canopy', 'naga-amphibious'] as const)(
    'a %s capital metropolis still has no walls',
    (style) => {
      expect(resolveStyleDefaultWallTopology(style, 'metropolis', { administrativeTier: 'capital' })).toBe('unwalled');
    },
  );

  it.each([
    ['town', undefined, 'unwalled'],
    ['city', 'none', 'unwalled'],
    ['city', 'capital', 'ward-walls'],
  ] as const)('a nomadic %s (seat: %s) is %s: only a capital city walls its core', (band, tier, walls) => {
    expect(resolveStyleDefaultWallTopology('nomadic', band, tier ? { administrativeTier: tier } : {})).toBe(walls);
  });

  it('a town that is no seat of government is unwalled, and the same town as a local seat is walled', () => {
    expect(resolveStyleDefaultWallTopology('greco-roman', 'town', { administrativeTier: 'none' })).toBe('unwalled');
    expect(resolveStyleDefaultWallTopology('greco-roman', 'town', { administrativeTier: 'municipal' })).not.toBe('unwalled');
  });
});

describe('institution names', () => {
  it.each([
    ['shrine', 'minor', 'Wayside Chapel'],
    ['temple', 'standard', 'Parish Church'],
    ['temple', 'major', 'Cathedral'],
  ] as const)('a medieval European %s of %s size is called a %s: sacred names grow with size', (kind, scale, label) => {
    expect(resolveInstitutionLabel(kind, 'medieval-european', scale)).toBe(label);
  });
});

describe('religion ontology, palette, and cell arrays', () => {
  it('defines the 8 fantasy paradigms, 3 behavioral levers, and 7 sacred figure kinds', () => {
    expect(RELIGION_FORMS).toEqual([
      'pantheon',
      'sovereign',
      'animism',
      'veneration',
      'patron',
      'discipline',
      'communion',
      'mystery',
    ]);
    expect(RELIGION_EXCLUSIVITIES).toEqual(['exclusive', 'pluralist', 'syncretic']);
    expect(RELIGION_OUTREACHES).toEqual(['missionary', 'communal', 'insular']);
    expect(RELIGION_ORIGIN_KINDS).toEqual(['original', 'schism', 'syncretic']);
    expect(SACRED_FIGURE_KINDS).toEqual([
      'deity',
      'patron',
      'spirit',
      'ancestor',
      'master',
      'chorus',
      'covenant',
    ]);
  });

  it('provides 16 matching hex and normalized RGB religion palette entries', () => {
    expect(RELIGION_PALETTE).toHaveLength(16);
    expect(RELIGION_PALETTE_RGB).toHaveLength(16);
    for (let i = 0; i < 16; i++) {
      const hex = RELIGION_PALETTE[i]!;
      expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      const [r, g, b] = RELIGION_PALETTE_RGB[i]!;
      expect(Math.round(r * 255)).toBe(parseInt(hex.slice(1, 3), 16));
      expect(Math.round(g * 255)).toBe(parseInt(hex.slice(3, 5), 16));
      expect(Math.round(b * 255)).toBe(parseInt(hex.slice(5, 7), 16));
    }
  });

  it('allocates zeroed religion cell arrays and a disjoint PIN_RELIGION bitflag', () => {
    const otherPins = PIN_ELEVATION | PIN_CLIMATE | PIN_BIOME | PIN_POLITY | PIN_CULTURE;
    expect(PIN_RELIGION).toBe(1 << 5);
    expect(PIN_RELIGION & otherPins).toBe(0);

    const cells = createEmptyWorldCells(16);
    expect(cells.religionId).toBeInstanceOf(Uint16Array);
    expect(cells.religionId).toHaveLength(16);
    expect(cells.religionShareOffsets).toBeInstanceOf(Uint32Array);
    expect(cells.religionShareOffsets).toHaveLength(17);
    expect(cells.religionShareIds).toBeInstanceOf(Uint16Array);
    expect(cells.religionShareIds).toHaveLength(0);
    expect(cells.religionShareWeights).toBeInstanceOf(Uint8Array);
    expect(cells.religionShareWeights).toHaveLength(0);
    expect(Array.from(cells.religionId).every((v) => v === 0)).toBe(true);
    expect(Array.from(cells.religionShareOffsets).every((v) => v === 0)).toBe(true);

    const sample: Religion = {
      id: 1,
      name: 'Court of Vael',
      form: 'patron',
      exclusivity: 'exclusive',
      outreach: 'communal',
      originKind: 'original',
      deities: [
        {
          id: 'deity-1',
          name: 'Vael',
          kind: 'patron',
          epithet: 'The Slumbering Leviathan',
          sphere: 'Tides & Sovereignty',
          rank: 'supreme',
        },
      ],
      tenets: ['Pilgrimage Mandate', 'Living Court'],
      centerSettlementId: 1,
      holySiteSettlementIds: [],
      expansionism: 1.2,
      colorHex: RELIGION_PALETTE[0]!,
      isCult: false,
      pinned: false,
    };
    expect(sample.form).toBe('patron');
  });
});

function makeTinyMesh(cellCount: number): MeshGraph {
  return {
    cellCount,
    vertexCount: 0,
    cellLon: new Float32Array(cellCount),
    cellLat: new Float32Array(cellCount),
    vertexLon: new Float32Array(0),
    vertexLat: new Float32Array(0),
    cellVertexOffsets: new Uint32Array(cellCount + 1),
    cellVertexIds: new Uint32Array(0),
    cellNeighborOffsets: new Uint32Array(cellCount + 1),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(cellCount),
  };
}

describe('language ontology, palette, and cell arrays', () => {
  it('defines language kinds, statuses, and 16 matching hex and normalized RGB palette entries', () => {
    expect(LANGUAGE_KINDS).toEqual(['language', 'dialect']);
    expect(LANGUAGE_STATUSES).toEqual(['living', 'liturgical', 'extinct']);
    expect(LANGUAGE_PALETTE).toHaveLength(16);
    expect(LANGUAGE_PALETTE_RGB).toHaveLength(16);
    for (let i = 0; i < 16; i++) {
      const hex = LANGUAGE_PALETTE[i]!;
      expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      const [r, g, b] = LANGUAGE_PALETTE_RGB[i]!;
      expect(Math.round(r * 255)).toBe(parseInt(hex.slice(1, 3), 16));
      expect(Math.round(g * 255)).toBe(parseInt(hex.slice(3, 5), 16));
      expect(Math.round(b * 255)).toBe(parseInt(hex.slice(5, 7), 16));
    }
  });

  it('allocates zeroed language cell CSR arrays, empty WorldState.languages, and a disjoint PIN_LANGUAGE bitflag', () => {
    const otherPins =
      PIN_ELEVATION | PIN_CLIMATE | PIN_BIOME | PIN_POLITY | PIN_CULTURE | PIN_RELIGION;
    expect(PIN_LANGUAGE).toBe(1 << 6);
    expect(PIN_LANGUAGE & otherPins).toBe(0);

    const state = createEmptyWorldState(createWorldMeta(42), makeTinyMesh(10));
    expect(state.languages).toEqual([]);
    expect(state.cells.languageId).toBeInstanceOf(Uint16Array);
    expect(state.cells.languageId).toHaveLength(10);
    expect(state.cells.languageShareOffsets).toBeInstanceOf(Uint32Array);
    expect(state.cells.languageShareOffsets).toHaveLength(11);
    expect(state.cells.languageShareIds).toBeInstanceOf(Uint16Array);
    expect(state.cells.languageShareIds).toHaveLength(0);
    expect(state.cells.languageShareWeights).toBeInstanceOf(Uint8Array);
    expect(state.cells.languageShareWeights).toHaveLength(0);

    const sample: Language = {
      id: 1,
      name: 'Tirilmic',
      kind: 'language',
      status: 'living',
      namebaseId: 'medieval-romance',
      colorHex: LANGUAGE_PALETTE[0]!,
      pinned: false,
    };
    expect(sample.kind).toBe('language');
  });
});

describe('world tone, culture palette, architectural palimpsest & cell arrays', () => {
  it('filters architectural styles cleanly by WorldTone', () => {
    expect(WORLD_TONES).toEqual(['historical', 'low-fantasy', 'high-fantasy']);
    expect(DEFAULT_WORLD_TONE).toBe('high-fantasy');
    expect(getStylesForTone('historical')).toHaveLength(18);
    expect(getStylesForTone('low-fantasy')).toHaveLength(23);
    expect(getStylesForTone('high-fantasy')).toHaveLength(27);
    expect(getStylesForTone('low-fantasy')).not.toContain('clockwork-automaton');
    expect(getStylesForTone('low-fantasy')).not.toContain('insectoid-hive');
    expect(getStylesForTone('low-fantasy')).toContain('subterranean-hold');
    expect(getStylesForTone('low-fantasy')).toContain('sylvan-canopy');
  });

  it('exports 16-slot CULTURE_PALETTE and initializes culture share & substrate cell arrays', () => {
    expect(CULTURE_STATUSES).toEqual(['living', 'subsumed', 'extinct']);
    expect(CULTURE_PALETTE).toHaveLength(16);
    expect(CULTURE_PALETTE_RGB).toHaveLength(16);
    for (let i = 0; i < 16; i++) {
      const hex = CULTURE_PALETTE[i]!;
      expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
      const [r, g, b] = CULTURE_PALETTE_RGB[i]!;
      expect(Math.round(r * 255)).toBe(parseInt(hex.slice(1, 3), 16));
      expect(Math.round(g * 255)).toBe(parseInt(hex.slice(3, 5), 16));
      expect(Math.round(b * 255)).toBe(parseInt(hex.slice(5, 7), 16));
    }

    const state = createEmptyWorldState(createWorldMeta(7), makeTinyMesh(5));
    expect(state.architecturalSpheres).toEqual([]);
    expect(state.meta.params.worldTone).toBe('high-fantasy');
    expect(state.cells.cultureShareOffsets).toBeInstanceOf(Uint32Array);
    expect(state.cells.cultureShareOffsets).toHaveLength(6);
    expect(state.cells.cultureShareIds).toBeInstanceOf(Uint16Array);
    expect(state.cells.cultureShareIds).toHaveLength(0);
    expect(state.cells.cultureShareWeights).toBeInstanceOf(Uint8Array);
    expect(state.cells.cultureShareWeights).toHaveLength(0);
    expect(state.cells.substrateCultureId).toBeInstanceOf(Uint16Array);
    expect(state.cells.substrateCultureId).toHaveLength(5);
    expect(state.cells.substrateStrength).toBeInstanceOf(Uint8Array);
    expect(state.cells.substrateStrength).toHaveLength(5);
    expect(isLivingCulture({ status: undefined })).toBe(true);
    expect(isLivingCulture({ status: 'living' })).toBe(true);
    expect(isLivingCulture({ status: 'subsumed' })).toBe(false);
    expect(isLivingCulture({ status: 'extinct' })).toBe(false);
  });

  it('validates settlement cultureShares sums and SettlementArchitecture invariants', () => {
    expect(validateSettlementInvariants({ ...validCity, cultureShares: { 1: 0.7, 2: 0.3 } })).toEqual([]);
    expect(validateSettlementInvariants({ ...validCity, cultureShares: { 1: 0.5, 2: 0.2 } }).length).toBeGreaterThan(0);
    expect(validateSettlementInvariants({ ...validCity, cultureShares: {} }, { requireCultureShares: true }).length).toBeGreaterThan(0);
    expect(
      validateSettlementInvariants({
        ...validCity,
        architecture: { primaryStyle: 'east-asian', substrateStyle: 'greco-roman', layeringMode: 'native' },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateSettlementInvariants({
        ...validCity,
        architecture: { primaryStyle: 'east-asian', substrateStyle: 'east-asian', layeringMode: 'conquest-overlay' },
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validateSettlementInvariants({
        ...validCity,
        architecture: { primaryStyle: 'east-asian', substrateStyle: 'greco-roman', layeringMode: 'conquest-overlay' },
      }),
    ).toEqual([]);
  });

  it('resolves palimpsest landmark styles cleanly across all 5 layering modes', () => {
    const conquest: SettlementArchitecture = {
      primaryStyle: 'islamic-persianate',
      substrateStyle: 'greco-roman',
      layeringMode: 'conquest-overlay',
    };
    expect(resolveLandmarkPalimpsestStyle(conquest, 'temple')).toBe('islamic-persianate');
    expect(resolveLandmarkPalimpsestStyle(conquest, 'barracks')).toBe('islamic-persianate');
    expect(resolveLandmarkPalimpsestStyle(conquest, 'university')).toBe('islamic-persianate');
    expect(resolveLandmarkPalimpsestStyle(conquest, 'bathhouse', { cultureTag: 'old-town', enclosureRank: 0 })).toBe('greco-roman');
    expect(resolveLandmarkPalimpsestStyle(conquest, 'market', { cultureTag: 'old-town', enclosureRank: 0 })).toBe('greco-roman');
    expect(resolveLandmarkPalimpsestStyle(conquest, 'market', { cultureTag: 'citadel-enclave', enclosureRank: 0 })).toBe('islamic-persianate');

    const dual: SettlementArchitecture = {
      primaryStyle: 'medieval-european',
      substrateStyle: 'east-asian',
      layeringMode: 'dual-city',
    };
    expect(resolveLandmarkPalimpsestStyle(dual, 'citadel', { cultureTag: 'citadel-enclave', enclosureRank: 0 })).toBe('medieval-european');
    expect(resolveLandmarkPalimpsestStyle(dual, 'market', { cultureTag: undefined, enclosureRank: 0 })).toBe('east-asian');

    const ruin: SettlementArchitecture = {
      primaryStyle: 'sylvan-canopy',
      substrateStyle: 'cyclopean-primordial',
      layeringMode: 'reoccupied-ruin',
    };
    expect(resolveLandmarkPalimpsestStyle(ruin, 'market')).toBe('sylvan-canopy');

    const syncretic: SettlementArchitecture = {
      primaryStyle: 'east-asian',
      substrateStyle: 'greco-roman',
      layeringMode: 'syncretic',
    };
    expect(resolveLandmarkPalimpsestStyle(syncretic, 'temple')).toBe('east-asian');
    expect(resolveLandmarkPalimpsestStyle(syncretic, 'bathhouse')).toBe('greco-roman');
  });
});

describe('province and municipality schema, palette, and cell arrays', () => {
  it('allocates provinces, municipalities, municipalityId, Uint16Array pinnedMask, and disjoint PIN_PROVINCE/PIN_MUNICIPALITY', () => {
    const state = createEmptyWorldState(createWorldMeta(123), makeTinyMesh(12));
    expect(state.provinces).toEqual([]);
    expect(state.municipalities).toEqual([]);
    expect(state.cells.provinceId).toBeInstanceOf(Uint16Array);
    expect(state.cells.municipalityId).toBeInstanceOf(Uint16Array);
    expect(state.cells.municipalityId).toHaveLength(12);
    expect(state.cells.pinnedMask).toBeInstanceOf(Uint16Array);

    const lowerPins =
      PIN_ELEVATION | PIN_CLIMATE | PIN_BIOME | PIN_POLITY | PIN_CULTURE | PIN_RELIGION | PIN_LANGUAGE;
    expect(PIN_PROVINCE).toBe(1 << 7);
    expect(PIN_MUNICIPALITY).toBe(1 << 8);
    expect(PIN_PROVINCE & lowerPins).toBe(0);
    expect(PIN_MUNICIPALITY & (lowerPins | PIN_PROVINCE)).toBe(0);

    state.cells.pinnedMask[0] = PIN_PROVINCE | PIN_MUNICIPALITY;
    expect(state.cells.pinnedMask[0]).toBe((1 << 7) | (1 << 8));
  });

  it('exports 12-entry POLITY_FILL_PALETTE_RGB and derives distinct tonal hex colors for slots 0..5', () => {
    expect(POLITY_FILL_PALETTE_RGB).toHaveLength(12);
    expect(SUBDIVISION_TINT_SHIFTS_RGB).toHaveLength(SUBDIVISION_TINT_COUNT);
    const provColors = Array.from({ length: SUBDIVISION_TINT_COUNT }, (_, t) =>
      deriveSubdivisionColorHex(1, t, 'province'),
    );
    const muniColors = Array.from({ length: SUBDIVISION_TINT_COUNT }, (_, t) =>
      deriveSubdivisionColorHex(1, t, 'municipality'),
    );
    for (const hex of [...provColors, ...muniColors]) {
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(new Set(provColors).size).toBe(SUBDIVISION_TINT_COUNT);
    expect(provColors[0]).toBe(muniColors[0]);
  });
});
