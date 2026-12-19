import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSPORT_TECH,
  RELIGION_PALETTE,
  createEmptyWorldCells,
  type Religion,
  type WorldState,
} from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import {
  CARTOGRAPHIC_OVERLAYS,
  getVisibleOverlays,
  resolveStreetBuildingReligion,
} from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';
import { computeWorldContentFingerprint } from '../src/worker/tile-cache-db.js';
import { fixtureWorldMeta } from '../../core/test/fixtures/world-meta.js';

const sampleReligions: Religion[] = [
  {
    id: 1,
    name: 'Faith of Sol',
    form: 'sovereign',
    exclusivity: 'exclusive',
    outreach: 'missionary',
    originKind: 'original',
    deities: [{ id: 'd1', name: 'Sol', kind: 'deity', sphere: 'Sun', rank: 'supreme' }],
    tenets: ['Sacred Canon', 'Strict Orthodoxy'],
    centerSettlementId: 1,
    holySiteSettlementIds: [2],
    expansionism: 1.1,
    colorHex: RELIGION_PALETTE[0]!,
    isCult: false,
    pinned: false,
  },
  {
    id: 2,
    name: 'Court of Vael',
    form: 'patron',
    exclusivity: 'exclusive',
    outreach: 'communal',
    originKind: 'original',
    deities: [{ id: 'd1', name: 'Vael', kind: 'patron', epithet: 'The Slumbering Leviathan', sphere: 'Tides', rank: 'supreme' }],
    tenets: ['Pilgrimage Mandate', 'Tidal Offerings'],
    centerSettlementId: 3,
    holySiteSettlementIds: [],
    expansionism: 1.0,
    colorHex: RELIGION_PALETTE[1]!,
    isCult: false,
    pinned: false,
  },
];

describe('Religions overlay, Map Key, and cache fingerprint', () => {
  it('exposes a Religions overlay toggle mapped to the religions layer', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'religions');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Religions');
    expect(def?.layerIds).toEqual(['religions']);
    expect(getVisibleOverlays(DEFAULT_TRANSPORT_TECH).some((o) => o.id === 'religions')).toBe(true);
  });

  it('includes a Religions section listing world faiths when religions are provided', () => {
    const withoutReligions = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);
    expect(withoutReligions.some((s) => s.id === 'religions')).toBe(false);

    const withReligions = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, sampleReligions);
    const section = withReligions.find((s) => s.id === 'religions');
    expect(section).toBeDefined();
    expect(section!.entries.some((e) => e.id === 'religion-mixed')).toBe(false);
    expect(section!.entries.some((e) => e.label === 'Faith of Sol')).toBe(true);
    expect(section!.entries.some((e) => e.label === 'Court of Vael')).toBe(true);
  });

  it('includes cells.religionId in computeWorldContentFingerprint', () => {
    const meta = fixtureWorldMeta(1);
    const cells = createEmptyWorldCells(16);
    const baseState = {
      meta,
      mesh: {
        cellCount: 16,
        vertexCount: 0,
        cellLon: new Float32Array(16),
        cellLat: new Float32Array(16),
        vertexLon: new Float32Array(0),
        vertexLat: new Float32Array(0),
        cellNeighborOffsets: new Uint32Array(17),
        cellNeighborIds: new Uint32Array(0),
        cellVertexOffsets: new Uint32Array(17),
        cellVertexIds: new Uint32Array(0),
        cellBoundaryFlags: new Uint8Array(16),
      },
      cells,
      waterbodies: [],
      landmassPolygons: [],
      rivers: [],
      tectonicPlates: [],
      tectonicBoundaries: [],
      volcanoes: [],
      cultures: [],
      languages: [],
      religions: [],
      namebases: [],
      polities: [],
      provinces: [],
      municipalities: [],
      settlements: [],
      routes: [],
    } as WorldState;

    const fpBefore = computeWorldContentFingerprint(baseState);
    baseState.cells.religionId[0] = 3;
    const fpAfter = computeWorldContentFingerprint(baseState);
    expect(fpAfter).not.toBe(fpBefore);
  });

function makeReligiousSettlementFixture(): WorldState['settlements'][number] {
  return {
    id: 1,
    religionShares: { 1: 0.65, 2: 0.35 },
    institutions: [
      {
        id: 'inst-temple-1',
        domain: 'religious',
        kind: 'temple',
        scale: 'major',
        distribution: 'compound',
        fortified: false,
        tag: 'Faith of Sol',
        anchoredWardId: 'w-sacred',
        pinned: false,
      },
      {
        id: 'inst-shrine-2',
        domain: 'religious',
        kind: 'shrine',
        scale: 'minor',
        distribution: 'dispersed',
        fortified: false,
        tag: 'Vael (Court of Vael)',
        anchoredWardId: 'w-harbor',
        pinned: false,
      },
      {
        id: 'inst-market',
        domain: 'economic',
        kind: 'market',
        scale: 'major',
        distribution: 'landmark',
        fortified: false,
        tag: 'Grand Exchange',
        anchoredWardId: 'w-trade',
        pinned: false,
      },
    ],
  } as unknown as WorldState['settlements'][number];
}

  it('resolves the religion for religious landmarks and shrine buildings in a city inspector', () => {
    const settlement = makeReligiousSettlementFixture();

    // Direct religion name on a temple landmark
    const temple = resolveStreetBuildingReligion(settlement, sampleReligions, {
      institutionId: 'inst-temple-1',
    });
    expect(temple?.label).toBe('Faith of Sol');
    expect(temple?.religion?.id).toBe(1);

    // Pantheon/patron "Deity (Religion)" tag matches the underlying religion
    const patronShrine = resolveStreetBuildingReligion(settlement, sampleReligions, {
      institutionId: 'inst-shrine-2',
    });
    expect(patronShrine?.label).toBe('Vael (Court of Vael)');
    expect(patronShrine?.religion?.id).toBe(2);

    // Non-religious landmark returns null
    expect(
      resolveStreetBuildingReligion(settlement, sampleReligions, {
        institutionId: 'inst-market',
      }),
    ).toBeNull();

    // Non-landmark 'shrine' building in a ward with a tagged religious institution picks that ward's faith
    const harborShrine = resolveStreetBuildingReligion(settlement, sampleReligions, {
      buildingKind: 'shrine',
      wardId: 'w-harbor',
    });
    expect(harborShrine?.label).toBe('Vael (Court of Vael)');
    expect(harborShrine?.religion?.id).toBe(2);

    // Non-landmark 'shrine' building in a ward without a dedicated religious institution falls back to dominant faith
    const genericShrine = resolveStreetBuildingReligion(settlement, sampleReligions, {
      buildingKind: 'shrine',
      wardId: 'w-residential',
    });
    expect(genericShrine?.label).toBe('Faith of Sol');
    expect(genericShrine?.religion?.id).toBe(1);

    // Non-religious regular building returns null
    expect(
      resolveStreetBuildingReligion(settlement, sampleReligions, {
        buildingKind: 'residential',
        wardId: 'w-sacred',
      }),
    ).toBeNull();

    // Style-signature religious landmark without an authoritative institution entry still resolves religion
    const sigMonastery = resolveStreetBuildingReligion(settlement, sampleReligions, {
      institutionId: 'sig-1',
      landmarkKind: 'monastery',
      wardId: 'w-harbor',
    });
    expect(sigMonastery?.label).toBe('Vael (Court of Vael)');
    expect(sigMonastery?.religion?.id).toBe(2);
  });
});
