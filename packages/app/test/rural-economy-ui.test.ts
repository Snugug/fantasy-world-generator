import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH, RURAL_LAND_USE_SPECS } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { applyOverlayVisibility, CARTOGRAPHIC_OVERLAYS } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';

describe('Land Use & Rural Economy overlay and Map Key', () => {
  it('registers the Land Use overlay covering land-use and rural-sites layers', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'land-use');
    expect(def).toBeDefined();
    expect(def!.label).toBe('Land Use');
    expect(def!.layerIds).toEqual(['land-use', 'rural-sites']);
  });

  it('keeps land-use and rural-sites layers off by default in every built-in style', () => {
    for (const style of BUILT_IN_STYLES) {
      for (const id of ['land-use', 'rural-sites']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer, `${style.id} missing ${id}`).toBeDefined();
        expect(layer?.visible, `${style.id} ${id} should start off`).toBe(false);
      }
    }
  });

  it('emits Land Use & Rural Economy Map Key entries only when the overlay is enabled', () => {
    const baseLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);
    expect(baseLegend.find((s) => s.id === 'land-use')).toBeUndefined();

    const styleWithLandUse = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(styleWithLandUse, 'land-use', true);

    const legend = mapLegend(styleWithLandUse, DEFAULT_TRANSPORT_TECH);
    const section = legend.find((s) => s.id === 'land-use');
    expect(section).toBeDefined();
    expect(section!.entries.length).toBe(RURAL_LAND_USE_SPECS.length + 5);
    expect(section!.entries.some((e) => e.id === 'rural-site-mining')).toBe(true);
    expect(section!.entries.some((e) => e.id === 'rural-site-industry')).toBe(true);
  });
});
