import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH } from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { mapLegend } from '../src/lib/map-legend.js';
import {
  CARTOGRAPHIC_OVERLAYS,
  applyOverlayVisibility,
  isOverlayChecked,
} from '../src/lib/studioHelpers.js';

describe('Provinces & Municipalities UI overlays and Map Key', () => {
  it('registers off-by-default Provinces and Municipalities overlays with all 3 layers each', () => {
    const provDef = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'provinces');
    const muniDef = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'municipalities');
    expect(provDef).toBeDefined();
    expect(muniDef).toBeDefined();
    expect(provDef!.layerIds).toEqual(['provinces', 'province-borders', 'province-labels']);
    expect(muniDef!.layerIds).toEqual([
      'municipalities',
      'municipality-borders',
      'municipality-labels',
    ]);

    const style = structuredClone(CLEAN_ATLAS_STYLE);
    expect(isOverlayChecked(style, 'provinces')).toBe(false);
    expect(isOverlayChecked(style, 'municipalities')).toBe(false);

    applyOverlayVisibility(style, 'provinces', true);
    expect(isOverlayChecked(style, 'provinces')).toBe(true);
    expect(style.layers.find((l) => l.id === 'provinces')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'province-borders')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'province-labels')?.visible).toBe(true);

    applyOverlayVisibility(style, 'municipalities', true);
    expect(isOverlayChecked(style, 'municipalities')).toBe(true);
    expect(style.layers.find((l) => l.id === 'municipalities')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'municipality-borders')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'municipality-labels')?.visible).toBe(true);
  });

  it('conditionally displays Provincial and Municipal border entries in Map Key only when visible', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    const defaultLines = mapLegend(style, DEFAULT_TRANSPORT_TECH).find((s) => s.id === 'lines')!;
    expect(defaultLines.entries.some((e) => e.id === 'border-province')).toBe(false);
    expect(defaultLines.entries.some((e) => e.id === 'border-municipality')).toBe(false);

    applyOverlayVisibility(style, 'provinces', true);
    const withProvLines = mapLegend(style, DEFAULT_TRANSPORT_TECH).find((s) => s.id === 'lines')!;
    const provEntry = withProvLines.entries.find((e) => e.id === 'border-province');
    expect(provEntry).toBeDefined();
    expect(provEntry!.sample.kind).toBe('line');
    if (provEntry!.sample.kind === 'line') {
      expect(provEntry!.sample.pattern).toBe('border');
      expect(provEntry!.sample.dash).toEqual([6, 4]);
    }
    expect(withProvLines.entries.some((e) => e.id === 'border-municipality')).toBe(false);

    applyOverlayVisibility(style, 'municipalities', true);
    const withBothLines = mapLegend(style, DEFAULT_TRANSPORT_TECH).find((s) => s.id === 'lines')!;
    const muniEntry = withBothLines.entries.find((e) => e.id === 'border-municipality');
    expect(muniEntry).toBeDefined();
    expect(muniEntry!.sample.kind).toBe('line');
    if (muniEntry!.sample.kind === 'line') {
      expect(muniEntry!.sample.pattern).toBe('border');
      expect(muniEntry!.sample.dash).toEqual([2.2, 3.6]);
    }
  });
});
