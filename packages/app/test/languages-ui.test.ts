import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRANSPORT_TECH,
  LANGUAGE_PALETTE,
  type Language,
  type Polity,
  type Settlement,
} from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import {
  applyOverlayVisibility,
  CARTOGRAPHIC_OVERLAYS,
  formatLanguageMeta,
  getVisibleOverlays,
  isOverlayChecked,
  resolveDeFactoPolityLanguage,
} from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';

const sampleLanguages: Language[] = [
  {
    id: 1,
    name: 'Tirilmic',
    kind: 'language',
    status: 'living',
    namebaseId: 'medieval-romance',
    originCultureId: 1,
    colorHex: LANGUAGE_PALETTE[0]!,
    pinned: false,
  },
  {
    id: 2,
    name: 'West Tirilmic',
    kind: 'dialect',
    status: 'living',
    parentLanguageId: 1,
    namebaseId: 'medieval-romance',
    originCultureId: 2,
    colorHex: LANGUAGE_PALETTE[1]!,
    pinned: false,
  },
  {
    id: 3,
    name: 'Old Tirilmic',
    kind: 'language',
    status: 'liturgical',
    namebaseId: 'medieval-romance',
    colorHex: LANGUAGE_PALETTE[2]!,
    pinned: false,
  },
];

describe('Languages overlay, Map Key, and Inspector helpers', () => {
  it('exposes a Languages overlay toggle mapped to the languages layer, off by default across all 4 themes', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'languages');
    expect(def).toBeDefined();
    expect(def?.label).toBe('Languages');
    expect(def?.testId).toBe('overlay-toggle-languages');
    expect(def?.layerIds).toEqual(['languages']);
    expect(getVisibleOverlays(DEFAULT_TRANSPORT_TECH).some((o) => o.id === 'languages')).toBe(true);

    for (const style of BUILT_IN_STYLES) {
      const cloned = structuredClone(style);
      expect(isOverlayChecked(cloned, 'languages')).toBe(false);
      const mutated = applyOverlayVisibility(cloned, 'languages', true);
      expect(mutated).toEqual(['languages']);
      expect(isOverlayChecked(cloned, 'languages')).toBe(true);
    }
  });

  it('includes a Languages section with multilingual hatch key and in-world descriptions (no Earth sound preset names)', () => {
    const withoutLanguages = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, []);
    expect(withoutLanguages.some((s) => s.id === 'languages')).toBe(false);

    const withLanguages = mapLegend(
      CLEAN_ATLAS_STYLE,
      DEFAULT_TRANSPORT_TECH,
      [],
      sampleLanguages,
    );
    const section = withLanguages.find((s) => s.id === 'languages');
    expect(section).toBeDefined();
    expect(section!.entries.some((e) => e.sample.kind === 'swatch-hatch')).toBe(true);
    const tirilmic = section!.entries.find((e) => e.label === 'Tirilmic');
    const westTirilmic = section!.entries.find((e) => e.label === 'West Tirilmic');
    expect(tirilmic?.description).toBe('Spoken language · Dialects: West Tirilmic.');
    expect(westTirilmic?.description).toBe('Dialect of Tirilmic.');
    // Never leak Earth-coded sound presets into the Map Key
    expect(section!.entries.every((e) => !e.description.includes('Romance'))).toBe(true);
    // Liturgical-only classical languages are not spoken on the map overlay
    expect(section!.entries.some((e) => e.label === 'Old Tirilmic')).toBe(false);
  });

  it('formatLanguageMeta returns purely in-world metadata without Earth sound preset labels', () => {
    expect(formatLanguageMeta(sampleLanguages[0]!, sampleLanguages)).toBe('');
    expect(formatLanguageMeta(sampleLanguages[1]!, sampleLanguages)).toBe('Dialect of Tirilmic');
    expect(formatLanguageMeta(sampleLanguages[2]!, sampleLanguages)).toBe('Classical');
  });

  it('resolveDeFactoPolityLanguage picks the population-weighted dominant living language for a polity', () => {
    const polity = {
      id: 10,
      officialLanguageIds: [],
    } as unknown as Polity;
    const settlements = [
      { id: 1, polityId: 10, population: 12000, languageShares: { 1: 0.7, 2: 0.3 } },
      { id: 2, polityId: 10, population: 4000, languageShares: { 2: 1.0 } },
      { id: 3, polityId: 99, population: 99000, languageShares: { 2: 1.0 } },
    ] as unknown as Settlement[];

    const deFacto = resolveDeFactoPolityLanguage(polity, settlements, sampleLanguages);
    expect(deFacto?.id).toBe(1);
  });
});
