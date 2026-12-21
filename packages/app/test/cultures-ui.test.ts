import { describe, expect, it } from 'vitest';
import type { Culture, TransportTechParams } from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import {
  CARTOGRAPHIC_OVERLAYS,
  formatArchitectureHeritage,
  formatSubstrateSummary,
  formatWardCultureTag,
} from '../src/lib/studioHelpers';
import { mapLegend } from '../src/lib/map-legend';

const sampleCultures: Culture[] = [
  {
    id: 1,
    name: 'Tirilmi',
    cultureType: 'generic',
    primaryLanguageId: 1,
    namebaseId: 'roman',
    colorHex: '#3b7ea1',
    originCellId: 1,
    expansionism: 1,
    status: 'subsumed',
    architecturalStyle: 'greco-roman',
    pinned: false,
  },
  {
    id: 2,
    name: 'Vaelori',
    cultureType: 'river',
    primaryLanguageId: 2,
    namebaseId: 'east-asian',
    colorHex: '#c96846',
    originCellId: 2,
    expansionism: 1,
    status: 'living',
    architecturalStyle: 'east-asian',
    pinned: false,
  },
  {
    id: 3,
    name: 'Aureli',
    cultureType: 'highland',
    primaryLanguageId: 3,
    namebaseId: 'roman',
    colorHex: '#778899',
    originCellId: 3,
    expansionism: 1,
    status: 'extinct',
    architecturalStyle: 'cyclopean-primordial',
    pinned: false,
  },
];

describe('Cultures & Architecture Studio UI helpers', () => {
  it('registers the cultures cartographic overlay', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'cultures');
    expect(def).toEqual({
      id: 'cultures',
      label: 'Cultures',
      inputId: 'overlay-toggle-cultures',
      inputName: 'overlayCultures',
      testId: 'overlay-toggle-cultures',
      layerIds: ['cultures'],
    });
  });

  it('formats settlement architectural heritage in plain English across all 5 layering modes', () => {
    expect(
      formatArchitectureHeritage(
        { primaryStyle: 'medieval-european', layeringMode: 'native' },
        sampleCultures,
      ),
    ).toBe('Medieval European');

    expect(
      formatArchitectureHeritage(
        {
          primaryStyle: 'islamic-persianate',
          substrateStyle: 'greco-roman',
          substrateCultureId: 1,
          layeringMode: 'conquest-overlay',
        },
        sampleCultures,
      ),
    ).toBe('Islamic Persianate over Greco-Roman (Tirilmi)');

    expect(
      formatArchitectureHeritage(
        {
          primaryStyle: 'medieval-european',
          substrateStyle: 'east-asian',
          substrateCultureId: 2,
          layeringMode: 'dual-city',
        },
        sampleCultures,
      ),
    ).toBe('Medieval European citadel over East Asian (Vaelori)');

    expect(
      formatArchitectureHeritage(
        {
          primaryStyle: 'sylvan-canopy',
          substrateStyle: 'cyclopean-primordial',
          substrateCultureId: 3,
          layeringMode: 'reoccupied-ruin',
        },
        sampleCultures,
      ),
    ).toBe('Sylvan Canopy inside Cyclopean Primordial ruins (Aureli)');

    expect(
      formatArchitectureHeritage(
        {
          primaryStyle: 'east-asian',
          substrateStyle: 'greco-roman',
          layeringMode: 'syncretic',
        },
        sampleCultures,
      ),
    ).toBe('East Asian & Greco-Roman blend');
  });

  it('formats ward cultural tags cleanly', () => {
    expect(formatWardCultureTag('foreign-quarter', 2, sampleCultures)).toBe('Foreign Quarter · Vaelori');
    expect(formatWardCultureTag('foreign-quarter', undefined, sampleCultures)).toBe('Foreign Quarter');
    expect(formatWardCultureTag('citadel-enclave', 1, sampleCultures)).toBe('Citadel Enclave · Tirilmi');
    expect(formatWardCultureTag('old-town', 3, sampleCultures)).toBe('Old Town · Aureli');
  });

  it('formats open-ground substrate notes cleanly', () => {
    expect(formatSubstrateSummary({ culture: sampleCultures[2]!, strength: 180 })).toBe(
      'Ancient substrate: Aureli (Extinct · Cyclopean Primordial)',
    );
    expect(formatSubstrateSummary({ culture: sampleCultures[0]!, strength: 140 })).toBe(
      'Former heartland: Tirilmi (Subsumed · Greco-Roman)',
    );
  });

  it('emits only living cultures in mapLegend', () => {
    const tech: TransportTechParams = { rail: false, airship: false, teleportation: false, railTunnels: false, railMaturity: 0 };
    const sections = mapLegend(CLEAN_ATLAS_STYLE, tech, [], [], sampleCultures);
    const cultSec = sections.find((s) => s.id === 'cultures');
    expect(cultSec).toBeDefined();
    expect(cultSec!.entries.map((e) => e.label)).toEqual(['Vaelori']);
  });
});
