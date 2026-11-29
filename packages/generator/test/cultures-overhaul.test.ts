import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  ARCHITECTURAL_STYLES,
  FANTASY_ARCHITECTURAL_STYLES,
  PIN_CULTURE,
  createEmptyWorldState,
  createPrng,
  createWorldMeta,
  getStylesForTone,
  isLivingCulture,
  validateSettlementInvariants,
  type ArchitecturalStyle,
  type MeshGraph,
  type Settlement,
  type SettlementArchitecture,
  type Ward,
  type WorldState,
} from '@fantasy-maps/core';
import {
  HARD_BIOME_STYLES,
  deriveReligionEcology,
  ecologicalCompatibility,
  generateCultures,
  generateCulturesSpread,
  generateDeitySet,
  generateReligionTenets,
  generateWorld,
  getBuiltInNamebase,
  isStyleBiomicallyPlausible,
  recomputeCultures,
  resolveSettlementArchitecture,
  synthesizeSettlementGeometry,
} from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';

const BANNED_EARTH_STEMS = [
  'Frankish',
  'Hanic',
  'Mexica',
  'Incan',
  'Varangian',
  'Kemet',
  'Shirekin',
  'Bantu',
  'Mayan',
  'Quechuan',
  'Swahili',
  'Nahuatl',
  'Akkadian',
  'Sumeri',
  'Chaldean',
  'Hellenic',
  'Rusyan',
  'Toltec',
  'Anasazi',
];

function makeTinyFlatMesh(): MeshGraph {
  // Single dry cell centered at (0, 40)
  return {
    cellCount: 1,
    vertexCount: 4,
    cellLon: new Float32Array([0]),
    cellLat: new Float32Array([40]),
    vertexLon: new Float32Array([-0.2, 0.2, 0.2, -0.2]),
    vertexLat: new Float32Array([39.8, 39.8, 40.2, 40.2]),
    cellVertexOffsets: new Uint32Array([0, 4]),
    cellVertexIds: new Uint32Array([0, 1, 2, 3]),
    cellNeighborOffsets: new Uint32Array([0, 0]),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array([0]),
  };
}

function makePalimpsestCityFixture(opts: {
  primaryStyle: ArchitecturalStyle;
  substrateStyle?: ArchitecturalStyle;
  layeringMode: SettlementArchitecture['layeringMode'];
  wallTopology?: Settlement['physicalForm']['wallTopology'];
  foreignStyle?: ArchitecturalStyle;
}): { state: WorldState; settlement: Settlement } {
  const meta = createWorldMeta(4242, { targetCellCount: 1, polityCount: 1 });
  const state = createEmptyWorldState(meta, makeTinyFlatMesh());
  state.cells.elevationMeters[0] = 120;
  state.cells.waterbodyId[0] = -1;
  state.cells.biomeId[0] = 6; // temperate-deciduous-forest
  state.cells.tempMeanC[0] = 14;
  state.cells.precipMm[0] = 800;
  state.cells.cultureId[0] = 1;
  state.cells.polityId[0] = 1;

  state.cultures = [
    {
      id: 1,
      name: 'Vaelori',
      status: 'living',
      primaryLanguageId: 1,
      namebaseId: 'medieval-romance',
      architecturalStyle: opts.primaryStyle,
      cultureType: 'generic',
      expansionism: 1.3,
      colorHex: '#c95b4e',
      originCellId: 0,
      pinned: false,
    },
  ];
  if (opts.substrateStyle) {
    state.cultures.push({
      id: 2,
      name: 'Tirilmi',
      status: opts.layeringMode === 'reoccupied-ruin' ? 'extinct' : 'subsumed',
      primaryLanguageId: 2,
      namebaseId: 'classical-greek',
      architecturalStyle: opts.substrateStyle,
      cultureType: 'generic',
      expansionism: 1.2,
      colorHex: '#3f82a8',
      originCellId: 0,
      pinned: false,
    });
  }
  if (opts.foreignStyle) {
    state.cultures.push({
      id: 3,
      name: 'Sildari',
      status: 'living',
      primaryLanguageId: 3,
      namebaseId: 'classical-chinese',
      architecturalStyle: opts.foreignStyle,
      cultureType: 'naval',
      expansionism: 1.0,
      colorHex: '#4e9b68',
      originCellId: 0,
      pinned: false,
    });
  }

  const wallTopology = opts.wallTopology ?? 'concentric-rings';
  const wards: Ward[] = [
    {
      id: 'ward-0',
      name: 'Upper Ward',
      landUse: 'civic',
      wealth: 'elite',
      density: 'sparse',
      enclosureRank: wallTopology === 'concentric-rings' ? 3 : wallTopology === 'ward-walls' ? 2 : 1,
      institutionIds: ['inst-palace', 'inst-citadel'],
      ...(opts.layeringMode === 'dual-city' ? { cultureTag: 'citadel-enclave' as const, cultureId: 1 } : {}),
      pinned: false,
    },
    {
      id: 'ward-1',
      name: 'Trades & Market Ward',
      landUse: 'commercial',
      wealth: 'affluent',
      density: 'moderate',
      enclosureRank: wallTopology === 'concentric-rings' ? 2 : 1,
      institutionIds: ['inst-market', 'inst-bath'],
      ...(opts.layeringMode === 'conquest-overlay' ? { cultureTag: 'old-town' as const, cultureId: 2 } : {}),
      pinned: false,
    },
    {
      id: 'ward-2',
      name: 'Artisans Quarter',
      landUse: 'artisanal',
      wealth: 'modest',
      density: 'dense',
      enclosureRank: 1,
      institutionIds: ['inst-temple'],
      pinned: false,
    },
    {
      id: 'ward-3',
      name: opts.foreignStyle ? 'Sildari Quarter' : 'Outer Sprawl',
      landUse: opts.foreignStyle ? 'maritime' : 'industrial',
      wealth: 'poor',
      density: 'dense',
      enclosureRank: 0,
      institutionIds: [],
      ...(opts.foreignStyle ? { cultureTag: 'foreign-quarter' as const, cultureId: 3 } : {}),
      pinned: false,
    },
  ];

  const settlement: Settlement = {
    id: 1,
    name: 'Palimpsestia',
    cellId: 0,
    lon: 0,
    lat: 40,
    polityId: 1,
    cultureId: 1,
    cultureShares: opts.foreignStyle ? { 1: 0.8, 3: 0.2 } : { 1: 1 },
    architecture: {
      primaryStyle: opts.primaryStyle,
      ...(opts.substrateStyle && opts.layeringMode !== 'native'
        ? { substrateStyle: opts.substrateStyle, substrateCultureId: 2 }
        : {}),
      layeringMode: opts.layeringMode,
    },
    religionShares: {},
    languageShares: {},
    citySeed: 777123,
    population: 18_000,
    administrativeTier: 'capital',
    boundaryPolygon: [
      [-0.015, 39.99],
      [0.015, 39.99],
      [0.015, 40.01],
      [-0.015, 40.01],
      [-0.015, 39.99],
    ],
    physicalForm: {
      wallTopology,
      terrainFeatures: [],
      waterFeatures: [],
    },
    economy: {
      prosperity: 0.7,
      inequality: 0.45,
      wealthShares: { destitute: 0.1, poor: 0.3, modest: 0.35, affluent: 0.18, elite: 0.07 },
      sectors: { administration: 0.5, craftwork: 0.5 },
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: 120,
    },
    institutions: [
      {
        id: 'inst-palace',
        domain: 'civic',
        kind: 'palace',
        scale: 'major',
        distribution: 'landmark',
        fortified: true,
        anchoredWardId: 'ward-0',
        pinned: false,
      },
      {
        id: 'inst-citadel',
        domain: 'military',
        kind: 'citadel',
        scale: 'major',
        distribution: 'landmark',
        fortified: true,
        anchoredWardId: 'ward-0',
        pinned: false,
      },
      {
        id: 'inst-market',
        domain: 'commercial',
        kind: 'market',
        scale: 'standard',
        distribution: 'landmark',
        fortified: false,
        anchoredWardId: 'ward-1',
        pinned: false,
      },
      {
        id: 'inst-bath',
        domain: 'civic',
        kind: 'bathhouse',
        scale: 'standard',
        distribution: 'landmark',
        fortified: false,
        anchoredWardId: 'ward-1',
        pinned: false,
      },
      {
        id: 'inst-temple',
        domain: 'religious',
        kind: 'temple',
        scale: 'major',
        distribution: 'landmark',
        fortified: false,
        anchoredWardId: 'ward-2',
        pinned: false,
      },
    ],
    wards,
    realizedGeometry: null,
    pinned: false,
  };

  state.settlements = [settlement];
  state.polities = [
    {
      id: 1,
      name: 'Palimpsest Realm',
      colorHex: '#c94a4a',
      sovereignty: 'sovereign',
      suzerainPolityId: null,
      regime: 'monarchy',
      capitalSettlementId: 1,
      dominantCultureId: 1,
      officialLanguageIds: [],
      officialReligionIds: [],
      stateReligionId: null,
      pinned: false,
    },
  ];
  return { state, settlement };
}

describe('Group 1C: Macro Architectural Spheres, Tone Filtering & Multi-Epoch History', () => {
  const standardWorld = generateWorld({
    worldSeed: 2026,
    targetCellCount: 3_600,
    polityCount: 8,
    settlementCount: 64,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('produces 2-5 macro architectural spheres with neighboring cultures sharing traditions', () => {
    const spheres = standardWorld.architecturalSpheres ?? [];
    expect(spheres.length).toBeGreaterThanOrEqual(2);
    expect(spheres.length).toBeLessThanOrEqual(5);

    const living = standardWorld.cultures.filter(isLivingCulture);
    expect(living.length).toBeGreaterThanOrEqual(5);
    const countsBySphere = new Map<number, number>();
    for (const c of living) {
      if (c.sphereId !== undefined) {
        countsBySphere.set(c.sphereId, (countsBySphere.get(c.sphereId) ?? 0) + 1);
      }
    }
    expect(Math.max(...countsBySphere.values())).toBeGreaterThanOrEqual(2);
  });

  it('enforces WorldTone style pools strictly (historical vs low-fantasy vs high-fantasy)', () => {
    const fantasySet = new Set<string>(FANTASY_ARCHITECTURAL_STYLES);
    const lowAllowed = new Set<string>(getStylesForTone('low-fantasy'));

    const hist = generateWorld({
      worldSeed: 42,
      targetCellCount: 2_600,
      polityCount: 6,
      settlementCount: 36,
      worldTone: 'historical',
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    for (const c of hist.cultures) {
      expect(fantasySet.has(c.architecturalStyle), c.architecturalStyle).toBe(false);
    }
    for (const sp of hist.architecturalSpheres ?? []) {
      expect(fantasySet.has(sp.architecturalStyle), sp.architecturalStyle).toBe(false);
    }

    const low = generateWorld({
      worldSeed: 42,
      targetCellCount: 2_600,
      polityCount: 6,
      settlementCount: 36,
      worldTone: 'low-fantasy',
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    for (const c of low.cultures) {
      expect(lowAllowed.has(c.architecturalStyle), c.architecturalStyle).toBe(true);
    }
  });

  it('eliminates Earth-coded culture stems and keeps ethnonyms distinct from language names', () => {
    const langById = new Map(standardWorld.languages.map((l) => [l.id, l]));
    for (const c of standardWorld.cultures) {
      expect(c.name.trim().length).toBeGreaterThan(0);
      for (const banned of BANNED_EARTH_STEMS) {
        expect(c.name).not.toContain(banned);
      }
      const primaryLang = langById.get(c.primaryLanguageId);
      if (primaryLang) {
        expect(c.name).not.toBe(primaryLang.name);
      }
    }
  });

  it('orders living cultures first, seeds extinct precursors with Ward-Perkins gradients, and covers 100% of dry land with living cultures', () => {
    let seenNonLiving = false;
    const livingIds = new Set<number>();
    const cultById = new Map(standardWorld.cultures.map((c) => [c.id, c]));
    for (const c of standardWorld.cultures) {
      if (isLivingCulture(c)) {
        expect(seenNonLiving).toBe(false);
        livingIds.add(c.id);
      } else {
        seenNonLiving = true;
      }
      if (c.status === 'subsumed') {
        expect(c.subsumedByCultureId).toBeDefined();
        expect(c.subsumedByCultureId).not.toBe(c.id);
        expect(cultById.has(c.subsumedByCultureId!)).toBe(true);
      }
    }

    const extinct = standardWorld.cultures.filter((c) => c.status === 'extinct');
    expect(extinct.length).toBeGreaterThanOrEqual(1);

    // Verify smooth core-to-frontier Ward-Perkins gradient
    let maxStr = 0;
    let minPositiveStr = 255;
    let zeroStrCells = 0;
    const { cells, mesh } = standardWorld;
    for (let c = 0; c < mesh.cellCount; c++) {
      const isDry = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
      if (!isDry) continue;
      expect(livingIds.has(cells.cultureId[c]!)).toBe(true);
      const st = cells.substrateStrength[c]!;
      if (st > 0) {
        if (st > maxStr) maxStr = st;
        if (st < minPositiveStr) minPositiveStr = st;
      } else {
        zeroStrCells++;
      }
    }
    expect(maxStr).toBeGreaterThan(200);
    expect(minPositiveStr).toBeLessThan(160);
    expect(zeroStrCells).toBeGreaterThan(0);

    // Every polity's dominantCultureId is living
    for (const p of standardWorld.polities) {
      expect(livingIds.has(p.dominantCultureId)).toBe(true);
    }

    // Non-living cultures receive liturgical/extinct languages and never parent living dialects
    const langById = new Map(standardWorld.languages.map((l) => [l.id, l]));
    for (const c of standardWorld.cultures) {
      if (!isLivingCulture(c)) {
        const l = langById.get(c.primaryLanguageId);
        expect(l).toBeDefined();
        expect(l!.status === 'liturgical' || l!.status === 'extinct').toBe(true);
        const livingChildren = standardWorld.languages.filter(
          (d) => d.status === 'living' && d.parentLanguageId === l!.id,
        );
        expect(livingChildren.length).toBe(0);
      }
    }
  });
});

describe('Group 1C: Phase B cultureShares, Phase 1 Invariance, Palimpsest & Pinning', () => {
  it('computes normalized living cultureShares, valid SettlementArchitecture, CSR cells, and stays Phase 1 invariant across transportTech', () => {
    const preInd = generateWorld({
      worldSeed: 777,
      targetCellCount: 2_800,
      polityCount: 6,
      settlementCount: 44,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    const fullTech = generateWorld({
      worldSeed: 777,
      targetCellCount: 2_800,
      polityCount: 6,
      settlementCount: 44,
      transportTech: { rail: true, airship: true, teleportation: true },
    });

    const livingIds = new Set(preInd.cultures.filter(isLivingCulture).map((c) => c.id));
    let multiCulturalCount = 0;
    for (let i = 0; i < preInd.settlements.length; i++) {
      const a = preInd.settlements[i]!;
      const b = fullTech.settlements[i]!;
      expect(validateSettlementInvariants(a, { requireCultureShares: true })).toEqual([]);
      expect(a.architecture).toBeDefined();
      const keys = Object.keys(a.cultureShares ?? {}).map(Number);
      for (const k of keys) expect(livingIds.has(k)).toBe(true);
      if (keys.length >= 2) multiCulturalCount++;

      // Phase 1 invariance: rail/airship/teleportation do not alter cultureShares or architecture
      expect(b.cultureShares).toEqual(a.cultureShares);
      expect(b.architecture).toEqual(a.architecture);
      expect(b.cultureId).toBe(a.cultureId);
    }
    expect(multiCulturalCount).toBeGreaterThanOrEqual(1);
    expect(Array.from(fullTech.cells.cultureId)).toEqual(Array.from(preInd.cells.cultureId));
    expect(Array.from(fullTech.cells.cultureShareOffsets)).toEqual(
      Array.from(preInd.cells.cultureShareOffsets),
    );
    expect(Array.from(fullTech.cells.cultureShareIds)).toEqual(
      Array.from(preInd.cells.cultureShareIds),
    );
    expect(Array.from(fullTech.cells.cultureShareWeights)).toEqual(
      Array.from(preInd.cells.cultureShareWeights),
    );
  });

  it('deterministically reproduces identical worlds and respects pinning under recomputeCultures', () => {
    const w1 = generateWorld({
      worldSeed: 1234,
      targetCellCount: 2_200,
      polityCount: 5,
      settlementCount: 30,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    const w2 = generateWorld({
      worldSeed: 1234,
      targetCellCount: 2_200,
      polityCount: 5,
      settlementCount: 30,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    expect(hashWorldState(w1)).toBe(hashWorldState(w2));

    const targetSettlement = w1.settlements[0]!;
    targetSettlement.pinned = true;
    const pinnedShares = { ...targetSettlement.cultureShares };
    const pinnedArch = { ...targetSettlement.architecture! };

    const pinCell = Array.from({ length: w1.mesh.cellCount }, (_, i) => i).find(
      (c) => w1.cells.elevationMeters[c]! >= 0 && w1.cells.waterbodyId[c] === -1,
    )!;
    const origCid = w1.cells.cultureId[pinCell]!;
    w1.cells.pinnedMask[pinCell] = w1.cells.pinnedMask[pinCell]! | PIN_CULTURE;

    recomputeCultures(w1, { cascade: true });
    expect(targetSettlement.cultureShares).toEqual(pinnedShares);
    expect(targetSettlement.architecture).toEqual(pinnedArch);
    expect(w1.cells.cultureId[pinCell]).toBe(origCid);
  });

  it('resolves all 5 SettlementArchitecture layering modes cleanly via resolveSettlementArchitecture', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'islamic-persianate',
      substrateStyle: 'greco-roman',
      layeringMode: 'native',
    });
    const pMap = new Map(state.polities.map((p) => [p.id, p]));
    const cMap = new Map(state.cultures.map((c) => [c.id, c]));

    // 1. Native
    state.cells.substrateCultureId[0] = 0;
    state.cells.substrateStrength[0] = 0;
    expect(resolveSettlementArchitecture(state, settlement, pMap, cMap).layeringMode).toBe('native');

    // 2. Reoccupied ruin (extinct precursor)
    state.cultures[1]!.status = 'extinct';
    state.cells.substrateCultureId[0] = 2;
    state.cells.substrateStrength[0] = 190;
    const ruinArch = resolveSettlementArchitecture(state, settlement, pMap, cMap);
    expect(ruinArch.layeringMode).toBe('reoccupied-ruin');
    expect(ruinArch.primaryStyle).toBe('islamic-persianate');
    expect(ruinArch.substrateStyle).toBe('greco-roman');

    // 3. Conquest overlay (subsumed substrate)
    state.cultures[1]!.status = 'subsumed';
    state.cells.substrateStrength[0] = 200;
    const conqArch = resolveSettlementArchitecture(state, settlement, pMap, cMap);
    expect(conqArch.layeringMode).toBe('conquest-overlay');
    expect(conqArch.substrateStyle).toBe('greco-roman');

    // 4. Dual city (ruling minority culture in seat)
    state.cultures[1]!.status = 'living';
    state.polities[0]!.dominantCultureId = 2;
    settlement.cultureShares = { 1: 0.72, 2: 0.28 };
    const dualArch = resolveSettlementArchitecture(state, settlement, pMap, cMap);
    expect(dualArch.layeringMode).toBe('dual-city');
    expect(dualArch.primaryStyle).toBe('greco-roman');
    expect(dualArch.substrateStyle).toBe('islamic-persianate');

    // 5. Syncretic (strong cross-sphere minority without conquest/dual-city)
    state.polities[0]!.dominantCultureId = 1;
    state.cells.substrateCultureId[0] = 0;
    state.cells.substrateStrength[0] = 0;
    settlement.cultureShares = { 1: 0.72, 2: 0.28 };
    const syncArch = resolveSettlementArchitecture(state, settlement, pMap, cMap);
    expect(syncArch.layeringMode).toBe('syncretic');
    expect(syncArch.substrateStyle).toBe('greco-roman');
  });
});

describe('Group 1C: Street-Level CityPalimpsest Multi-Style Synthesis', () => {
  const idxOf = (style: ArchitecturalStyle) => ARCHITECTURAL_STYLES.indexOf(style);

  it('conquest-overlay preserves substrate walls & inner-core buildings while putting primaryStyle on outer sprawl & monuments', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'islamic-persianate',
      substrateStyle: 'greco-roman',
      layeringMode: 'conquest-overlay',
      wallTopology: 'concentric-rings',
    });
    const geom = synthesizeSettlementGeometry(state, settlement);
    const primIdx = idxOf('islamic-persianate');
    const subIdx = idxOf('greco-roman');

    expect(geom.walls.length).toBeGreaterThan(0);
    expect(geom.wallStyleIndex).toBe(subIdx);
    expect(geom.streetStyleIndex).toBe(subIdx);
    expect(geom.walls.every((w) => w.styleIndex === subIdx)).toBe(true);

    const innerBuildings = geom.buildings.filter((b) => b.wardId === 'ward-1');
    const outerBuildings = geom.buildings.filter((b) => b.wardId === 'ward-3');
    expect(innerBuildings.length).toBeGreaterThan(0);
    expect(innerBuildings.every((b) => b.styleIndex === subIdx)).toBe(true);
    if (outerBuildings.length > 0) {
      expect(outerBuildings.every((b) => b.styleIndex === primIdx)).toBe(true);
    }

    const temple = geom.landmarks.find((l) => l.kind === 'temple');
    const bath = geom.landmarks.find((l) => l.kind === 'bathhouse');
    expect(temple?.styleIndex).toBe(primIdx);
    expect(bath?.styleIndex).toBe(subIdx);
  });

  it('dual-city puts conquering citadel in primaryStyle and civilian wards & plaza in substrateStyle', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'medieval-european',
      substrateStyle: 'east-asian',
      layeringMode: 'dual-city',
      wallTopology: 'ward-walls',
    });
    const geom = synthesizeSettlementGeometry(state, settlement);
    const primIdx = idxOf('medieval-european');
    const subIdx = idxOf('east-asian');

    const citadelWard = geom.wards.find((w) => w.wardId === 'ward-0');
    const marketWard = geom.wards.find((w) => w.wardId === 'ward-1');
    expect(citadelWard?.styleIndex).toBe(primIdx);
    expect(marketWard?.styleIndex).toBe(subIdx);

    const plaza = geom.groundAreas.find((g) => g.kind === 'plaza');
    expect(plaza?.styleIndex).toBe(subIdx);

    const citadelLm = geom.landmarks.find((l) => l.kind === 'citadel');
    const marketLm = geom.landmarks.find((l) => l.kind === 'market');
    expect(citadelLm?.styleIndex).toBe(primIdx);
    expect(marketLm?.styleIndex).toBe(subIdx);
  });

  it('reoccupied-ruin retains precursor walls even when the living style is normally unwalled', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'sylvan-canopy',
      substrateStyle: 'cyclopean-primordial',
      layeringMode: 'reoccupied-ruin',
      wallTopology: 'ring-wall',
    });
    const geom = synthesizeSettlementGeometry(state, settlement);
    const primIdx = idxOf('sylvan-canopy');
    const subIdx = idxOf('cyclopean-primordial');

    expect(geom.walls.length).toBeGreaterThan(0);
    expect(geom.walls.every((w) => w.styleIndex === subIdx)).toBe(true);
    expect(geom.buildings.length).toBeGreaterThan(0);
    expect(geom.buildings.every((b) => b.styleIndex === primIdx)).toBe(true);
  });

  it('renders foreign quarters in minority style while keeping urban-pad on primaryStyle and staying safe across extreme scales', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'insectoid-hive',
      substrateStyle: 'cyclopean-primordial',
      layeringMode: 'syncretic',
      wallTopology: 'ring-wall',
      foreignStyle: 'east-asian',
    });
    const geom = synthesizeSettlementGeometry(state, settlement);
    const primIdx = idxOf('insectoid-hive');
    const foreignIdx = idxOf('east-asian');

    const urbanPad = geom.groundAreas.find((g) => g.kind === 'urban-pad');
    if (urbanPad) expect(urbanPad.styleIndex).toBe(primIdx);

    const fqWard = geom.wards.find((w) => w.wardId === 'ward-3');
    expect(fqWard?.styleIndex).toBe(foreignIdx);

    for (const v of geom.boundsMeters) {
      expect(Number.isFinite(v)).toBe(true);
    }
    expect(geom.buildings.length).toBeGreaterThan(20);
  });

  it('interweaves both styles across syncretic cores (even 1-ward villages) with canopy crowns and octagonal sylvan landmarks', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'east-asian',
      substrateStyle: 'sylvan-canopy',
      layeringMode: 'syncretic',
      wallTopology: 'unwalled',
    });
    // Collapse to a 1-ward village with 60/40 cultural mix
    settlement.population = 1_200;
    settlement.administrativeTier = 'village';
    settlement.cultureShares = { 1: 0.6, 2: 0.4 };
    settlement.wards = [settlement.wards[0]!];
    settlement.wards[0]!.enclosureRank = 0;
    settlement.institutions = [
      {
        id: 'inst-market',
        domain: 'commercial',
        kind: 'market',
        scale: 'standard',
        distribution: 'landmark',
        fortified: false,
        anchoredWardId: 'ward-0',
        pinned: false,
      },
      {
        id: 'inst-temple',
        domain: 'religious',
        kind: 'temple',
        scale: 'standard',
        distribution: 'landmark',
        fortified: false,
        anchoredWardId: 'ward-0',
        pinned: false,
      },
    ];

    const geom = synthesizeSettlementGeometry(state, settlement);
    const eastAsianIdx = idxOf('east-asian');
    const sylvanIdx = idxOf('sylvan-canopy');

    const coreEastAsian = geom.buildings.filter((b) => b.wardId === 'ward-0' && b.styleIndex === eastAsianIdx);
    const coreSylvan = geom.buildings.filter((b) => b.wardId === 'ward-0' && b.styleIndex === sylvanIdx);
    expect(coreEastAsian.length).toBeGreaterThan(5);
    expect(coreSylvan.length).toBeGreaterThan(5);
    expect(coreSylvan.some((b) => b.kind === 'canopy-deck')).toBe(true);

    // Sylvan canopy-deck clusters must have green canopy-zone crowns anchored beneath them
    const canopyZones = geom.groundAreas.filter((g) => g.kind === 'canopy-zone');
    expect(canopyZones.length).toBeGreaterThan(0);

    // Sylvan market landmark uses an octagonal ring (8+ vertices, not a 4-vertex generic rectangle)
    const market = geom.landmarks.find((l) => l.kind === 'market');
    expect(market?.styleIndex).toBe(sylvanIdx);
    expect((market?.parts[0]?.ring.length ?? 0) / 2).toBeGreaterThanOrEqual(8);
  });

  it('uses substrate street layout pattern in conquest-overlay and reoccupied-ruin settlements', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'east-asian',
      substrateStyle: 'sylvan-canopy',
      layeringMode: 'conquest-overlay',
      wallTopology: 'unwalled',
    });
    const geom = synthesizeSettlementGeometry(state, settlement);
    expect(geom.streets.some((st) => st.tier === 'canopy-walk')).toBe(true);
  });

  it('renders visible fragmented ruined walls and inspectable ruined monuments even in unwalled reoccupied-ruin villages', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'medieval-european',
      substrateStyle: 'cyclopean-primordial',
      layeringMode: 'reoccupied-ruin',
      wallTopology: 'unwalled',
    });
    settlement.population = 950;
    settlement.administrativeTier = 'none';
    settlement.wards = [settlement.wards[0]!];
    settlement.wards[0]!.enclosureRank = 0;
    settlement.institutions = [];

    const geom = synthesizeSettlementGeometry(state, settlement);
    const subIdx = idxOf('cyclopean-primordial');

    expect(geom.walls.length).toBeGreaterThan(0);
    expect(geom.walls.every((w) => w.ruined === true && w.styleIndex === subIdx)).toBe(true);
    const ruinedLandmarks = geom.landmarks.filter((l) => l.ruined === true);
    expect(ruinedLandmarks.length).toBeGreaterThanOrEqual(1);
    expect(ruinedLandmarks[0]!.styleIndex).toBe(subIdx);
    expect(ruinedLandmarks[0]!.parts.length).toBeGreaterThanOrEqual(2);
  });

  it('prevents biome-locked styles like sylvan-canopy from appearing on open grassland settlements', () => {
    const { state, settlement } = makePalimpsestCityFixture({
      primaryStyle: 'sylvan-canopy',
      substrateStyle: 'east-asian',
      layeringMode: 'native',
    });
    // Place settlement on temperate-grassland (index 5)
    state.cells.biomeId[0] = BIOMES.indexOf('temperate-grassland');
    const pMap = new Map(state.polities.map((p) => [p.id, p]));
    const cMap = new Map(state.cultures.map((c) => [c.id, c]));

    const arch = resolveSettlementArchitecture(state, settlement, pMap, cMap);
    expect(arch.primaryStyle).not.toBe('sylvan-canopy');
    expect(HARD_BIOME_STYLES.has('sylvan-canopy')).toBe(true);
    expect(
      isStyleBiomicallyPlausible('sylvan-canopy', 120, 'temperate-grassland', 14, 600, 1, {
        oceanNeighbors: 0,
        lakeNeighbors: 0,
        landNeighbors: 6,
        maxRelief: 40,
      }),
    ).toBe(false);
    expect(
      isStyleBiomicallyPlausible('hillside-burrow', 120, 'temperate-grassland', 14, 600, 1, {
        oceanNeighbors: 0,
        lakeNeighbors: 0,
        landNeighbors: 6,
        maxRelief: 40,
      }),
    ).toBe(true);
    expect(
      isStyleBiomicallyPlausible('hillside-burrow', 120, 'desert', 30, 80, 0, {
        oceanNeighbors: 0,
        lakeNeighbors: 0,
        landNeighbors: 6,
        maxRelief: 40,
      }),
    ).toBe(false);
    expect(
      isStyleBiomicallyPlausible('subterranean-hold', 120, 'temperate-grassland', 14, 600, 1, {
        oceanNeighbors: 0,
        lakeNeighbors: 0,
        landNeighbors: 6,
        maxRelief: 40,
      }),
    ).toBe(false);

    // Every generated settlement in a full world respects hard-biome architectural plausibility
    const world = generateWorld({
      worldSeed: 2026,
      targetCellCount: 2_800,
      polityCount: 8,
      settlementCount: 48,
      transportTech: { rail: false, airship: false, teleportation: false },
    });
    for (const s of world.settlements) {
      const biome = BIOMES[world.cells.biomeId[s.cellId]!]!;
      if (s.architecture?.primaryStyle === 'sylvan-canopy') {
        expect(biome.includes('forest')).toBe(true);
      }
      if (s.architecture?.substrateStyle === 'sylvan-canopy') {
        expect(biome.includes('forest')).toBe(true);
      }
    }
  });

  it('grounds animist spirits, tenets, and ecological spread in hearth biomes while letting riparian faiths thrive along desert rivers', () => {
    const base = getBuiltInNamebase('classical-greek');
    const rng = createPrng(9911);

    const desertSpirits = generateDeitySet(base, 'animism', rng, {
      biome: 'desert',
      hasRiver: false,
      hasHarbor: false,
      isHighland: false,
    });
    expect(desertSpirits.some((d) => d.sphere.includes('Groves') || d.sphere.includes('Rivers') || d.sphere.includes('Tides'))).toBe(false);
    expect(desertSpirits.some((d) => d.sphere.includes('Oases'))).toBe(true);

    const tundraSpirits = generateDeitySet(base, 'animism', rng, {
      biome: 'tundra',
      hasRiver: false,
      hasHarbor: false,
      isHighland: false,
    });
    expect(tundraSpirits.some((d) => d.sphere.includes('Groves') || d.sphere.includes('Rivers'))).toBe(false);
    expect(tundraSpirits.some((d) => d.sphere.includes('Frost'))).toBe(true);

    const desertTenets = generateReligionTenets('animism', 'syncretic', 'insular', rng, {
      biome: 'desert',
      hasRiver: false,
    });
    expect(desertTenets).toContain('Oasis Custodianship');

    const riparianEcology = deriveReligionEcology(
      { form: 'animism', tenets: ['Sacred Landmarks', 'Sacred Waters'], deities: [] },
      'temperate-deciduous-forest',
      120,
      12,
      false,
    );
    expect(riparianEcology).toBe('riparian');
    // Nile/Euphrates effect: river-worship thrives in a desert settlement on a major river, fades in dry desert/tundra
    expect(ecologicalCompatibility('riparian', 'desert', 100, 10, false)).toBeGreaterThan(1.0);
    expect(ecologicalCompatibility('riparian', 'desert', 100, 0, false)).toBeLessThan(0.25);
    expect(ecologicalCompatibility('riparian', 'tundra', 100, 0, false)).toBeLessThan(0.25);
    expect(ecologicalCompatibility('forest', 'desert', 100, 0, false)).toBeLessThan(0.25);
  });
});
