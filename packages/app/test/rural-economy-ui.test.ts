import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH, RURAL_LAND_USE_SPECS } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { applyOverlayVisibility, CARTOGRAPHIC_OVERLAYS } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';
import { searchA11yFeatures, type RealmA11yGroup } from '../src/lib/map-a11y/model.js';

describe('Land Use & Rural Economy overlay and Map Key', () => {
  it('registers the Land Use overlay covering land-use and rural-sites layers', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'land-use');
    expect(def).toBeDefined();
    expect(def!.label).toBe('Land Use');
    expect(def!.layerIds).toEqual(['land-use', 'rural-sites']);
  });

  it('keeps land-use and rural-sites layers off by default while keeping mines-quarries visible in every built-in style', () => {
    for (const style of BUILT_IN_STYLES) {
      for (const id of ['land-use', 'rural-sites']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer, `${style.id} missing ${id}`).toBeDefined();
        expect(layer?.visible, `${style.id} ${id} should start off`).toBe(false);
      }
      const minesLayer = style.layers.find((l) => l.id === 'mines-quarries');
      expect(minesLayer, `${style.id} missing mines-quarries`).toBeDefined();
      expect(minesLayer?.visible, `${style.id} mines-quarries should start visible`).toBe(true);
    }
  });

  it('places mine/quarry icons under Land Use rather than Settlements and expands full entries when Land Use is enabled', () => {
    const baseLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);
    const settlementsSection = baseLegend.find((s) => s.id === 'settlements');
    expect(settlementsSection?.entries.some((e) => e.id.includes('mine'))).toBe(false);
    const baseLandUse = baseLegend.find((s) => s.id === 'land-use');
    expect(baseLandUse?.entries.map((e) => e.id)).toEqual(['rural-site-mining']);

    const styleWithLandUse = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(styleWithLandUse, 'land-use', true);

    const legend = mapLegend(styleWithLandUse, DEFAULT_TRANSPORT_TECH);
    const section = legend.find((s) => s.id === 'land-use');
    expect(section).toBeDefined();
    expect(section!.entries.length).toBe(RURAL_LAND_USE_SPECS.length + 5);
    expect(section!.entries.some((e) => e.id === 'rural-site-mining')).toBe(true);
    expect(section!.entries.some((e) => e.id === 'rural-site-industry')).toBe(true);
  });

  it('finds gem mines and quarries in location search by name and by mineral specialty', () => {
    const groups: RealmA11yGroup[] = [
      {
        key: 'realm-1',
        label: 'Yaromnialand',
        realm: null,
        cities: [],
        ruralSites: [
          {
            kind: 'rural-site',
            id: 'rural-site-10',
            siteId: 10,
            polityId: 1,
            siteKind: 'mine',
            specialty: 'Diamond',
            name: 'Osnabruck Diggings',
            realmName: 'Yaromnialand',
            lon: 12,
            lat: 42,
            subtitle: 'Diamond · Mine near Hamburt',
            description: 'Diamond mine in Yaromnialand.',
          },
          {
            kind: 'rural-site',
            id: 'rural-site-11',
            siteId: 11,
            polityId: 1,
            siteKind: 'quarry',
            specialty: 'Building Limestone',
            name: 'Segos Crag',
            realmName: 'Yaromnialand',
            lon: 13,
            lat: 41,
            subtitle: 'Building Limestone · Quarry near Ulmenbeck',
            description: 'Building Limestone quarry in Yaromnialand.',
          },
        ],
      },
    ];

    expect(searchA11yFeatures(groups, 'diamond').map((f) => f.name)).toEqual(['Osnabruck Diggings']);
    expect(searchA11yFeatures(groups, 'osnabruck').map((f) => f.name)).toEqual(['Osnabruck Diggings']);
    expect(searchA11yFeatures(groups, 'quarry').map((f) => f.name)).toEqual(['Segos Crag']);
    expect(searchA11yFeatures(groups, 'limestone').map((f) => f.name)).toEqual(['Segos Crag']);
  });
});
