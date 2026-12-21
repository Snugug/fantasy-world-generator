import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
import { applyOverlayVisibility, CARTOGRAPHIC_OVERLAYS, getVisibleOverlays } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';

describe('Tectonic overlays, always-visible volcanoes, and Map Key', () => {
  it('registers Seismic Zones (gated by hasTectonics) while volcanoes have no overlay toggle', () => {
    const volc = CARTOGRAPHIC_OVERLAYS.find((o) => (o.id as string) === 'volcanoes');
    const seis = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'seismic-zones');
    expect(volc).toBeUndefined();
    expect(seis?.label).toBe('Seismic Zones');
    expect(seis?.layerIds).toEqual(['seismic-zones', 'fault-lines']);

    const withTec = getVisibleOverlays(DEFAULT_TRANSPORT_TECH, true);
    const withoutTec = getVisibleOverlays(DEFAULT_TRANSPORT_TECH, false);
    expect(withTec.some((o) => o.id === 'seismic-zones')).toBe(true);
    expect(withoutTec.some((o) => o.id === 'seismic-zones')).toBe(false);
  });

  it('keeps volcanoes always visible by default and keeps seismic-zones and fault-lines off by default in every built-in style', () => {
    for (const style of BUILT_IN_STYLES) {
      const volcLayer = style.layers.find((l) => l.id === 'volcanoes');
      expect(volcLayer, `${style.id} missing volcanoes`).toBeDefined();
      expect(volcLayer?.visible, `${style.id} volcanoes should start on`).toBe(true);
      for (const id of ['seismic-zones', 'fault-lines']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer, `${style.id} missing ${id}`).toBeDefined();
        expect(layer?.visible, `${style.id} ${id} should start off`).toBe(false);
      }
    }
  });

  it('groups peaks, forests, lakes, and volcanoes under Natural formations, and keeps seismic hazards in Geology & Hazards', () => {
    const baseLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, [], [], [], { hasTectonics: true });
    expect(baseLegend.find((s) => s.id === 'geology')).toBeUndefined();
    const natural = baseLegend.find((s) => s.id === 'natural-formations');
    expect(natural).toBeDefined();
    expect(natural!.entries.map((e) => e.id)).toEqual([
      'natural-peak',
      'natural-forest',
      'natural-lake',
      'volcano-active',
      'volcano-dormant',
    ]);

    const nonTecLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH, [], [], [], { hasTectonics: false });
    expect(nonTecLegend.find((s) => s.id === 'natural-formations')!.entries.map((e) => e.id)).toEqual([
      'natural-peak',
      'natural-forest',
      'natural-lake',
    ]);

    const styleWithSeis = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(styleWithSeis, 'seismic-zones', true);

    const geoLegend = mapLegend(styleWithSeis, DEFAULT_TRANSPORT_TECH, [], [], [], { hasTectonics: true });
    const geo = geoLegend.find((s) => s.id === 'geology');
    expect(geo).toBeDefined();
    expect(geo!.entries.map((e) => e.id)).toEqual([
      'seismic-moderate',
      'seismic-high',
      'seismic-severe',
      'fault-line',
    ]);
  });
});
