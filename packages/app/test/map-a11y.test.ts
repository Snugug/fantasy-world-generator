import { describe, expect, it } from 'vitest';
import type { CityA11yLandmark, CityA11yWard, WorldSummary } from '../src/worker/protocol.js';
import { supportsHtmlInCanvas } from '../src/lib/map-a11y/feature-detect.js';
import {
  buildRealmA11yGroups,
  computeScreenSpaceCanvasTransform,
  indexA11yFeatures,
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
            { id: 'w2', name: 'Old Quarter', landUse: 'civic', lon: 8.03, lat: 35.03 },
            { id: 'w1', name: 'Harbor Ward', landUse: 'maritime', lon: 8.01, lat: 35.01 },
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
