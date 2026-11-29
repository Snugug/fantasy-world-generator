import { describe, expect, it } from 'vitest';
import type { CityA11yLandmark, CityA11yWard, WorldSummary } from '../src/worker/protocol.js';
import { supportsHtmlInCanvas } from '../src/lib/map-a11y/feature-detect.js';
import {
  buildRealmA11yGroups,
  buildVisibleTreeNodes,
  computeScreenSpaceCanvasTransform,
  findAdjacentRealmNode,
  findNextTypeAheadNode,
  getDefaultFinderList,
  getLayerFeatures,
  getLayerForFeature,
  indexA11yFeatures,
  searchA11yFeatures,
  STREET_A11Y_MIN_ZOOM,
} from '../src/lib/map-a11y/model.js';

function makeSummary(): WorldSummary {
  return {
    meta: {
      bounds: { minLon: -20, minLat: 20, maxLon: 20, maxLat: 60 },
      planetRadiusMeters: 6_371_000,
    },
    polities: [
      { id: 1, name: 'Northmark', colorHex: '#446688', capitalSettlementId: 10 },
      { id: 2, name: 'Sunreach', colorHex: '#aa8844', capitalSettlementId: 20 },
    ],
    polityGeo: {
      1: { anchorLon: -5, anchorLat: 50, bounds: { minLon: -10, minLat: 45, maxLon: 0, maxLat: 55 } },
      2: { anchorLon: 8, anchorLat: 35, bounds: { minLon: 2, minLat: 30, maxLon: 14, maxLat: 40 } },
    },
    cultures: [],
    settlements: [
      { id: 11, name: 'Pinewatch', polityId: 1, administrativeTier: 'municipal', population: 3200, lon: -6, lat: 49 },
      { id: 10, name: 'Frosthold', polityId: 1, administrativeTier: 'capital', population: 18000, lon: -4, lat: 51 },
      { id: 20, name: 'Solara', polityId: 2, administrativeTier: 'capital', population: 42000, lon: 8, lat: 35 },
      { id: 30, name: 'Driftwood', polityId: null, administrativeTier: 'none', population: 900, lon: -15, lat: 25 },
    ],
    riverCount: 4,
    routeCount: 3,
    glyphAtlas: { width: 1, height: 1, alphaTexels: new Uint8Array(1), glyphs: {} },
  } as unknown as WorldSummary;
}

describe('supportsHtmlInCanvas', () => {
  it('returns false in Node where HTMLCanvasElement is undefined', () => {
    expect(supportsHtmlInCanvas()).toBe(false);
  });

  it('detects content property on HTMLCanvasElement.prototype when defined', () => {
    const g = globalThis as Record<string, unknown>;
    const hadGlobal = 'HTMLCanvasElement' in g;
    const prev = g.HTMLCanvasElement;
    try {
      class FakeCanvasWithoutContent {}
      g.HTMLCanvasElement = FakeCanvasWithoutContent;
      expect(supportsHtmlInCanvas()).toBe(false);

      class FakeCanvasWithContent {
        get content() {
          return '';
        }
      }
      g.HTMLCanvasElement = FakeCanvasWithContent;
      expect(supportsHtmlInCanvas()).toBe(true);
    } finally {
      if (hadGlobal) {
        g.HTMLCanvasElement = prev;
      } else {
        delete g.HTMLCanvasElement;
      }
    }
  });
});

describe('buildRealmA11yGroups', () => {
  it('returns an empty list when summary is null', () => {
    expect(buildRealmA11yGroups(null, new Map(), 5)).toEqual([]);
  });

  it('groups settlements under realms sorted by total population, with capitals first and unclaimed trailing', () => {
    const groups = buildRealmA11yGroups(makeSummary(), new Map(), 5);
    expect(groups.map((g) => g.label)).toEqual(['Sunreach', 'Northmark', 'Unclaimed Frontier']);

    expect(groups[0]!.realm?.kind).toBe('realm');
    expect(groups[0]!.realm?.lon).toBe(8);
    expect(groups[0]!.realm?.lat).toBe(35);
    expect(groups[0]!.realm?.bounds).toEqual({ minLon: 2, minLat: 30, maxLon: 14, maxLat: 40 });
    expect(groups[0]!.cities.map((c) => c.feature.name)).toEqual(['Solara']);
    expect(groups[1]!.cities.map((c) => c.feature.name)).toEqual(['Frosthold', 'Pinewatch']);
    expect(groups[2]!.realm).toBeNull();
    expect(groups[2]!.cities.map((c) => c.feature.name)).toEqual(['Driftwood']);

    expect(groups[0]!.cities[0]!.feature.description).toContain('Capital');
    expect(groups[0]!.cities[0]!.feature.description).toContain('Sunreach');
    expect(groups[0]!.cities[0]!.feature.description).toContain('42,000');
  });

  it('falls back defensively when summary.polityGeo is missing', () => {
    const summaryWithoutGeo = makeSummary();
    delete (summaryWithoutGeo as { polityGeo?: unknown }).polityGeo;

    const groups = buildRealmA11yGroups(summaryWithoutGeo, new Map(), 5);
    expect(groups[0]!.realm?.lon).toBe(8);
    expect(groups[0]!.realm?.lat).toBe(35);
    expect(groups[0]!.realm?.bounds).toEqual(summaryWithoutGeo.meta.bounds);
    expect(groups[1]!.realm?.lon).toBe(-4);
    expect(groups[1]!.realm?.lat).toBe(51);
  });

  it('attaches street-level wards and landmarks only at z >= STREET_A11Y_MIN_ZOOM', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [
            { id: 'w2', name: 'Old Quarter', landUse: 'civic', lon: 8.03, lat: 35.03, outline: [] },
            { id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] },
          ],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Grand Lighthouse',
              kind: 'harbor',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);

    const macro = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM - 0.1);
    expect(macro[0]!.cities[0]!.wards).toEqual([]);
    expect(macro[0]!.cities[0]!.landmarks).toEqual([]);

    const street = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM);
    expect(street[0]!.cities[0]!.wards.map((w) => w.name)).toEqual(['Harbor Ward', 'Old Quarter']);
    expect(street[0]!.cities[0]!.landmarks.map((l) => l.name)).toEqual(['Grand Lighthouse']);

    const byId = indexA11yFeatures(street);
    expect(byId.get(street[0]!.realm!.id)?.kind).toBe('realm');
    expect(byId.get(street[0]!.cities[0]!.feature.id)?.kind).toBe('city');
    expect(byId.get(street[0]!.cities[0]!.wards[0]!.id)?.kind).toBe('ward');
    expect(byId.get(street[0]!.cities[0]!.landmarks[0]!.id)?.kind).toBe('landmark');
  });

  it('scopes street-level wards and landmarks to activeStreetSettlementId when provided', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        10,
        {
          wards: [{ id: 'w10', name: 'Frost Gate', landUse: 'civic', lon: -4.01, lat: 51.01, outline: [] }],
          landmarks: [],
        },
      ],
      [
        20,
        {
          wards: [{ id: 'w20', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] }],
          landmarks: [
            {
              institutionId: 'i20',
              localizedLabel: 'Grand Lighthouse',
              kind: 'harbor',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);

    const scoped = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM, 20);
    // Sunreach -> Solara (id 20) gets street details
    expect(scoped[0]!.cities[0]!.wards).toHaveLength(1);
    expect(scoped[0]!.cities[0]!.landmarks).toHaveLength(1);
    // Northmark -> Frosthold (id 10) is suppressed while settlement 20 is active
    expect(scoped[1]!.cities[0]!.wards).toEqual([]);
    expect(scoped[1]!.cities[0]!.landmarks).toEqual([]);

    // Below street zoom, even an activeStreetSettlementId does not attach street features
    const macroScoped = buildRealmA11yGroups(
      makeSummary(),
      details,
      STREET_A11Y_MIN_ZOOM - 0.5,
      20,
    );
    expect(macroScoped[0]!.cities[0]!.wards).toEqual([]);
    expect(macroScoped[0]!.cities[0]!.landmarks).toEqual([]);

    // When activeStreetSettlementId is null, all cached cities at street zoom get street features
    const unscoped = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM, null);
    expect(unscoped[0]!.cities[0]!.wards).toHaveLength(1);
    expect(unscoped[1]!.cities[0]!.wards).toHaveLength(1);
  });
});

describe('searchA11yFeatures', () => {
  it('matches case-insensitively, ranks exact then prefix before substring, prefers capitals/realms on ties, and caps to limit', () => {
    const summary = makeSummary();
    summary.polities.push({
      id: 3,
      name: 'Sunspire Marches',
      colorHex: '#cc9944',
      capitalSettlementId: 31,
    } as never);
    summary.settlements.push(
      {
        id: 31,
        name: 'Sundown',
        polityId: 3,
        administrativeTier: 'capital',
        population: 25000,
        lon: 1,
        lat: 30,
      } as never,
      {
        id: 32,
        name: 'New Sunhaven',
        polityId: 3,
        administrativeTier: 'municipal',
        population: 80000,
        lon: 2,
        lat: 31,
      } as never,
      {
        id: 33,
        name: 'Sunlit Hamlet',
        polityId: 3,
        administrativeTier: 'none',
        population: 500,
        lon: 3,
        lat: 32,
      } as never,
    );
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [{ id: 'w1', name: 'Sun Market', landUse: 'commercial', lon: 8.01, lat: 35.01, outline: [] }],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Sun Temple',
              kind: 'temple',
              scale: 'major',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);

    const groups = buildRealmA11yGroups(summary, details, STREET_A11Y_MIN_ZOOM, 20);

    // Empty query returns top features capped to limit, preferring realms and capitals
    const initial = searchA11yFeatures(groups, '', 4);
    expect(initial).toHaveLength(4);
    expect(initial.every((f) => f.kind === 'realm' || f.kind === 'city')).toBe(true);

    // Exact match ranks first; prefix matches rank before substring ("New Sunhaven"),
    // and capitals/realms rank above minor settlements and wards/landmarks on prefix ties.
    const sunResults = searchA11yFeatures(groups, '  SUN ');
    expect(sunResults.map((f) => f.name)).toEqual([
      'Sundown',
      'Sunspire Marches',
      'Sunreach',
      'Sunlit Hamlet',
      'Sun Market',
      'Sun Temple',
      'New Sunhaven',
    ]);

    const exactSolara = searchA11yFeatures(groups, 'solara');
    expect(exactSolara.map((f) => f.name)).toEqual(['Solara']);

    const capped = searchA11yFeatures(groups, 'sun', 3);
    expect(capped).toHaveLength(3);

    expect(searchA11yFeatures(groups, 'nonexistent-xyz')).toEqual([]);
  });
});

describe('computeScreenSpaceCanvasTransform', () => {
  it('returns translation coordinates centering the element border box on (screenX, screenY)', () => {
    const t = computeScreenSpaceCanvasTransform(400, 300, 80, 30);
    expect(t.tx).toBe(360);
    expect(t.ty).toBe(285);
  });

  it('applies optional offsetY to vertical translation', () => {
    const t = computeScreenSpaceCanvasTransform(400, 300, 80, 30, -12);
    expect(t.tx).toBe(360);
    expect(t.ty).toBe(273);
  });
});

describe('buildVisibleTreeNodes', () => {
  it('returns an empty list for empty groups', () => {
    expect(buildVisibleTreeNodes([], new Set())).toEqual([]);
  });

  it('flattens expanded realms, cities, street details, and unclaimed frontier with correct levels, parents, and set metadata', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [{ id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] }],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Grand Lighthouse',
              kind: 'harbor',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
      [
        30,
        {
          wards: [{ id: 'w30', name: 'Tide Dock', landUse: 'maritime', lon: -15.01, lat: 25.01, outline: [] }],
          landmarks: [],
        },
      ],
    ]);

    const groups = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM, null);
    const nodes = buildVisibleTreeNodes(groups, new Set());

    expect(
      nodes.map((n) => ({
        id: n.feature.id,
        level: n.level,
        parentId: n.parentId,
        isExpandable: n.isExpandable,
        isExpanded: n.isExpanded,
        posInSet: n.posInSet,
        setSize: n.setSize,
      })),
    ).toEqual([
      { id: 'realm-2', level: 1, parentId: null, isExpandable: true, isExpanded: true, posInSet: 1, setSize: 3 },
      { id: 'city-20', level: 2, parentId: 'realm-2', isExpandable: true, isExpanded: true, posInSet: 1, setSize: 1 },
      { id: 'ward-20-w1', level: 3, parentId: 'city-20', isExpandable: false, isExpanded: false, posInSet: 1, setSize: 2 },
      { id: 'landmark-20-i1', level: 3, parentId: 'city-20', isExpandable: false, isExpanded: false, posInSet: 2, setSize: 2 },
      { id: 'realm-1', level: 1, parentId: null, isExpandable: true, isExpanded: true, posInSet: 2, setSize: 3 },
      { id: 'city-10', level: 2, parentId: 'realm-1', isExpandable: true, isExpanded: false, posInSet: 1, setSize: 2 },
      { id: 'city-11', level: 2, parentId: 'realm-1', isExpandable: true, isExpanded: false, posInSet: 2, setSize: 2 },
      { id: 'city-30', level: 1, parentId: null, isExpandable: true, isExpanded: true, posInSet: 3, setSize: 3 },
      { id: 'ward-30-w30', level: 2, parentId: 'city-30', isExpandable: false, isExpanded: false, posInSet: 1, setSize: 1 },
    ]);
  });

  it('omits cities and street nodes beneath collapsed realms and marks empty realms non-expandable', () => {
    const summary = makeSummary();
    summary.polities.push({
      id: 9,
      name: 'Emptyhold',
      colorHex: '#222222',
      capitalSettlementId: 0,
    } as never);
    const groups = buildRealmA11yGroups(summary, new Map(), 5);
    const nodes = buildVisibleTreeNodes(groups, new Set(['realm-1']));

    expect(
      nodes.map((n) => ({
        id: n.feature.id,
        level: n.level,
        isExpandable: n.isExpandable,
        isExpanded: n.isExpanded,
        posInSet: n.posInSet,
        setSize: n.setSize,
      })),
    ).toEqual([
      { id: 'realm-2', level: 1, isExpandable: true, isExpanded: true, posInSet: 1, setSize: 4 },
      { id: 'city-20', level: 2, isExpandable: true, isExpanded: false, posInSet: 1, setSize: 1 },
      { id: 'realm-1', level: 1, isExpandable: true, isExpanded: false, posInSet: 2, setSize: 4 },
      { id: 'realm-9', level: 1, isExpandable: false, isExpanded: false, posInSet: 3, setSize: 4 },
      { id: 'city-30', level: 1, isExpandable: true, isExpanded: false, posInSet: 4, setSize: 4 },
    ]);
  });
});

describe('findNextTypeAheadNode', () => {
  it('matches case-insensitively after currentId and wraps around once', () => {
    const groups = buildRealmA11yGroups(makeSummary(), new Map(), 5);
    const nodes = buildVisibleTreeNodes(groups, new Set());
    // Order: Sunreach, Solara, Northmark, Frosthold, Pinewatch, Driftwood
    expect(findNextTypeAheadNode(nodes, 'realm-2', 's')?.feature.id).toBe('city-20');
    expect(findNextTypeAheadNode(nodes, 'city-20', 'S')?.feature.id).toBe('realm-2');
    expect(findNextTypeAheadNode(nodes, 'city-30', 'p')?.feature.id).toBe('city-11');
    expect(findNextTypeAheadNode(nodes, null, 'f')?.feature.id).toBe('city-10');
    expect(findNextTypeAheadNode(nodes, 'realm-2', 'z')).toBeNull();
    expect(findNextTypeAheadNode([], null, 's')).toBeNull();
  });
});

describe('findAdjacentRealmNode', () => {
  it('jumps forward and backward across level-1 nodes without wrapping', () => {
    const groups = buildRealmA11yGroups(makeSummary(), new Map(), 5);
    const nodes = buildVisibleTreeNodes(groups, new Set());
    // Level 1 nodes: realm-2 (idx 0), realm-1 (idx 2), city-30 (idx 5)
    expect(findAdjacentRealmNode(nodes, 'realm-2', 1)?.feature.id).toBe('realm-1');
    expect(findAdjacentRealmNode(nodes, 'city-20', 1)?.feature.id).toBe('realm-1');
    expect(findAdjacentRealmNode(nodes, 'realm-1', 1)?.feature.id).toBe('city-30');
    expect(findAdjacentRealmNode(nodes, 'city-30', 1)).toBeNull();

    expect(findAdjacentRealmNode(nodes, 'city-30', -1)?.feature.id).toBe('realm-1');
    expect(findAdjacentRealmNode(nodes, 'city-11', -1)?.feature.id).toBe('realm-1');
    expect(findAdjacentRealmNode(nodes, 'realm-1', -1)?.feature.id).toBe('realm-2');
    expect(findAdjacentRealmNode(nodes, 'realm-2', -1)).toBeNull();

    expect(findAdjacentRealmNode(nodes, null, 1)?.feature.id).toBe('realm-2');
    expect(findAdjacentRealmNode(nodes, null, -1)?.feature.id).toBe('city-30');
    expect(findAdjacentRealmNode([], null, 1)).toBeNull();
  });
});

describe('getLayerFeatures and getLayerForFeature', () => {
  it('captures realms, realm-scoped cities, and city-scoped wards/landmarks strictly within each layer', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [{ id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] }],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Grand Spire',
              kind: 'temple',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);
    const groups = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM, 20);
    const byId = indexA11yFeatures(groups);

    expect(getLayerFeatures(groups, { kind: 'realms' }).map((f) => f.id)).toEqual([
      'realm-2',
      'realm-1',
      'city-30',
    ]);
    expect(getLayerFeatures(groups, { kind: 'cities', realmKey: 'realm-1' }).map((f) => f.id)).toEqual([
      'city-10',
      'city-11',
    ]);
    expect(getLayerFeatures(groups, { kind: 'streets', settlementId: 20 }).map((f) => f.id)).toEqual([
      'ward-20-w1',
      'landmark-20-i1',
    ]);

    expect(getLayerForFeature(byId.get('realm-1')!)).toEqual({ kind: 'realms' });
    expect(getLayerForFeature(byId.get('city-10')!)).toEqual({
      kind: 'cities',
      realmKey: 'realm-1',
    });
    expect(getLayerForFeature(byId.get('city-30')!)).toEqual({ kind: 'realms' });
    expect(getLayerForFeature(byId.get('ward-20-w1')!)).toEqual({
      kind: 'streets',
      settlementId: 20,
    });
  });

  it('scopes the default empty-query finder list cleanly to realms, current realm cities, or current city places without truncation', () => {
    const details = new Map<number, { wards: CityA11yWard[]; landmarks: CityA11yLandmark[] }>([
      [
        20,
        {
          wards: [{ id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01, outline: [] }],
          landmarks: [
            {
              institutionId: 'i1',
              localizedLabel: 'Grand Spire',
              kind: 'temple',
              scale: 'monumental',
              lon: 8.02,
              lat: 35.02,
            },
          ],
        },
      ],
    ]);
    const groups = buildRealmA11yGroups(makeSummary(), details, STREET_A11Y_MIN_ZOOM, 20);

    // World view (null or realms): all realms, complete and unmixed
    expect(getDefaultFinderList(groups, null)).toMatchObject({
      label: 'Realms',
    });
    expect(getDefaultFinderList(groups, null).items.map((f) => f.id)).toEqual([
      'realm-2',
      'realm-1',
    ]);
    expect(getDefaultFinderList(groups, { kind: 'realms' }).items.map((f) => f.id)).toEqual([
      'realm-2',
      'realm-1',
    ]);

    // Inside a realm: all cities of that realm (capital first)
    const realmCities = getDefaultFinderList(groups, { kind: 'cities', realmKey: 'realm-1' });
    expect(realmCities.label).toBe('Northmark');
    expect(realmCities.items.map((f) => f.id)).toEqual(['city-10', 'city-11']);

    // Inside a city: all wards & landmarks of that city
    const cityPlaces = getDefaultFinderList(groups, { kind: 'streets', settlementId: 20 });
    expect(cityPlaces.label).toBe('Solara');
    expect(cityPlaces.items.map((f) => f.id)).toEqual(['ward-20-w1', 'landmark-20-i1']);
  });
});
