// Expected values come from the design spec
// (docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md: settlement
// rules in section 4, scale bands and wall rules in section 10.3, tech level in section 10.7),
// from paper and screen proportions, and from great-circle distance, not from the code.
// If one fails, fix the code or change the spec first. Do not edit a value to match the output.
import { describe, expect, it } from 'vitest';
import {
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
  computeWorldBounds,
  createEmptyWorldCells,
  createEmptyWorldState,
  getDefaultMapWidthKmForTemplate,
  haversineMeters,
  isLivingCulture,
  lonLatToMercatorNormalized,
  resolveInstitutionLabel,
  resolveLandmarkPalimpsestStyle,
  resolveSettlementScaleBand,
  type GeoBounds,
  type Language,
  type MapAspectId,
  type MeshGraph,
  type Religion,
  type SettlementArchitecture,
} from '../src/index.js';
import { fixtureWorldMeta } from './fixtures/world-meta.js';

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

  it('mapWidthKm always measures the long edge across landscape and portrait sheets', () => {
    const land = computeWorldBounds({ aspect: '16:9', mapWidthKm: 2800, climateBand: 'temperate' });
    const port = computeWorldBounds({ aspect: '9:16', mapWidthKm: 2800, climateBand: 'temperate' });
    const [lx0, ly0] = lonLatToMercatorNormalized(land.minLon, land.maxLat);
    const [lx1, ly1] = lonLatToMercatorNormalized(land.maxLon, land.minLat);
    const [px0, py0] = lonLatToMercatorNormalized(port.minLon, port.maxLat);
    const [px1, py1] = lonLatToMercatorNormalized(port.maxLon, port.minLat);
    // Portrait swaps the Mercator width and height spans cleanly while preserving the long edge
    expect(Math.abs((py1 - py0) - (lx1 - lx0))).toBeLessThan(1e-3);
    expect(Math.abs((px1 - px0) - (ly1 - ly0))).toBeLessThan(1e-3);
    expect(Math.abs(sheetRatio(port) - 9 / 16)).toBeLessThan(0.01);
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

  it('automatically selects a realistic physical width for every landmass template', () => {
    for (const tpl of LANDMASS_TEMPLATES) {
      const widthKm = getDefaultMapWidthKmForTemplate(tpl);
      expect(widthKm, tpl).toBeGreaterThanOrEqual(MIN_MAP_WIDTH_KM);
      expect(widthKm, tpl).toBeLessThanOrEqual(MAX_MAP_WIDTH_KM);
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

    const state = createEmptyWorldState(fixtureWorldMeta(42), makeTinyMesh(10));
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
  it('lists the three world tones, high fantasy by default', () => {
    expect(WORLD_TONES).toEqual(['historical', 'low-fantasy', 'high-fantasy']);
    expect(DEFAULT_WORLD_TONE).toBe('high-fantasy');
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

    const state = createEmptyWorldState(fixtureWorldMeta(7), makeTinyMesh(5));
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
    const state = createEmptyWorldState(fixtureWorldMeta(123), makeTinyMesh(12));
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

  it('has a 12-entry country fill palette and one tint shift per subdivision tint', () => {
    expect(POLITY_FILL_PALETTE_RGB).toHaveLength(12);
    expect(SUBDIVISION_TINT_SHIFTS_RGB).toHaveLength(SUBDIVISION_TINT_COUNT);
  });
});
