import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH, RURAL_LAND_USE_SPECS } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '@fantasy-maps/renderer';
import { applyOverlayVisibility, CARTOGRAPHIC_OVERLAYS } from '../src/lib/studioHelpers.js';
import { mapLegend } from '../src/lib/map-legend.js';
import { searchA11yFeatures, type RealmA11yGroup } from '../src/lib/map-a11y/model.js';

describe('Land Use & Rural Economy overlay and Map Key', () => {
  it('registers the Land Use overlay covering only the land-use polygon layer while countryside sites stay visible', () => {
    const def = CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'land-use');
    expect(def).toBeDefined();
    expect(def!.label).toBe('Land Use');
    expect(def!.layerIds).toEqual(['land-use']);
  });

  it('keeps the land-use polygon overlay off by default while keeping both mines-quarries and rural-sites visible in every built-in style', () => {
    for (const style of BUILT_IN_STYLES) {
      const landUseLayer = style.layers.find((l) => l.id === 'land-use');
      expect(landUseLayer, `${style.id} missing land-use`).toBeDefined();
      expect(landUseLayer?.visible, `${style.id} land-use should start off`).toBe(false);

      for (const id of ['mines-quarries', 'rural-sites']) {
        const layer = style.layers.find((l) => l.id === id);
        expect(layer, `${style.id} missing ${id}`).toBeDefined();
        expect(layer?.visible, `${style.id} ${id} should start visible`).toBe(true);
      }
    }
  });

  it('places all Economy land-use swatches and countryside site icons under Economy rather than Settlements', () => {
    const baseLegend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);
    const settlementsSection = baseLegend.find((s) => s.id === 'settlements');
    expect(settlementsSection?.entries.some((e) => e.id.includes('mine'))).toBe(false);

    const economySection = baseLegend.find((s) => s.id === 'land-use');
    expect(economySection).toBeDefined();
    expect(economySection!.title).toBe('Economy');
    expect(economySection!.entries.length).toBe(RURAL_LAND_USE_SPECS.length + 5);
    expect(economySection!.entries.some((e) => e.id === 'rural-site-mining')).toBe(true);
    expect(economySection!.entries.some((e) => e.id === 'rural-site-industry')).toBe(true);
    expect(economySection!.entries.some((e) => e.id === `land-use-${RURAL_LAND_USE_SPECS[0]!.kind}`)).toBe(true);

    const styleWithLandUse = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(styleWithLandUse, 'land-use', true);
    const enabledSection = mapLegend(styleWithLandUse, DEFAULT_TRANSPORT_TECH).find((s) => s.id === 'land-use');
    expect(enabledSection!.entries.length).toBe(RURAL_LAND_USE_SPECS.length + 5);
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
