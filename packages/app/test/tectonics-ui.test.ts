import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { applyOverlayVisibility, CARTOGRAPHIC_OVERLAYS, getVisibleOverlays } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';

describe('Tectonic overlays and Map Key', () => {
  it('registers Volcanoes and Seismic Zones overlays, gated by hasTectonics', () => {
    const volc = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'volcanoes');
    const seis = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'seismic-zones');
    expect(volc?.label).toBe('Volcanoes');
    expect(volc?.layerIds).toEqual(['volcanoes']);
    expect(seis?.label).toBe('Seismic Zones');
    expect(seis?.layerIds).toEqual(['seismic-zones', 'fault-lines']);

    const withTec = getVisibleOverlays(DEFAULT_TRANSPORT_TECH, true);
    const withoutTec = getVisibleOverlays(DEFAULT_TRANSPORT_TECH, false);
    expect(withTec.some((o) => o.id === 'volcanoes')).toBe(true);
    expect(withTec.some((o) => o.id === 'seismic-zones')).toBe(true);
    expect(withoutTec.some((o) => o.id === 'volcanoes')).toBe(false);
    expect(withoutTec.some((o) => o.id === 'seismic-zones')).toBe(false);
  });

  it('keeps volcanoes, seismic-zones, and fault-lines off by default in every built-in style', () => {
    for (const style of BUILT_IN_STYLES) {
      for (const id of ['volcanoes', 'seismic-zones', 'fault-lines']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer, `${style.id} missing ${id}`).toBeDefined();
        expect(layer?.visible, `${style.id} ${id} should start off`).toBe(false);
      }
    }
  });

  it('adds Geology & Hazards legend entries only when Volcanoes or Seismic Zones overlays are enabled', () => {
    const baseLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, [], [], [], { hasTectonics: true });
    expect(baseLegend.find((s) => s.id === 'geology')).toBeUndefined();

    const styleWithGeo = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(styleWithGeo, 'volcanoes', true);
    applyOverlayVisibility(styleWithGeo, 'seismic-zones', true);

    const geoLegend = mapLegend(styleWithGeo, DEFAULT_TRANSPORT_TECH, [], [], [], { hasTectonics: true });
    const geo = geoLegend.find((s) => s.id === 'geology');
    expect(geo).toBeDefined();
    expect(geo!.entries.map((e) => e.id)).toEqual([
      'volcano-active',
      'volcano-dormant',
      'seismic-moderate',
      'seismic-high',
      'seismic-severe',
      'fault-line',
    ]);
  });
});
