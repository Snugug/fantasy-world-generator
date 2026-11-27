import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSPORT_TECH,
  RELIGION_PALETTE,
  createEmptyWorldCells,
  createWorldMeta,
  type Religion,
  type WorldState,
} from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { CARTOGRAPHIC_OVERLAYS, getVisibleOverlays } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';
import { computeWorldContentFingerprint } from '../src/worker/tile-cache-db.js';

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

  it('includes a Religions section with multi-faith hatch key and world faiths when religions are provided', () => {
    const withoutReligions = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);
    expect(withoutReligions.some((s) => s.id === 'religions')).toBe(false);

    const withReligions = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, sampleReligions);
    const section = withReligions.find((s) => s.id === 'religions');
    expect(section).toBeDefined();
    expect(section!.entries.some((e) => e.sample.kind === 'swatch-hatch')).toBe(true);
    expect(section!.entries.some((e) => e.label === 'Faith of Sol')).toBe(true);
    expect(section!.entries.some((e) => e.label === 'Court of Vael')).toBe(true);
  });

  it('includes cells.religionId in computeWorldContentFingerprint', () => {
    const meta = createWorldMeta(1);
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
      religions: [],
      namebases: [],
      polities: [],
      settlements: [],
      routes: [],
    } as WorldState;

    const fpBefore = computeWorldContentFingerprint(baseState, true);
    baseState.cells.religionId[0] = 3;
    const fpAfter = computeWorldContentFingerprint(baseState, true);
    expect(fpAfter).not.toBe(fpBefore);
  });
});
