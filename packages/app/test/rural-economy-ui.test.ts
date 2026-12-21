import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSPORT_TECH, RURAL_LAND_USE_SPECS } from '@fantasy-maps/core';
import { BUILT_IN_STYLES, CLEAN_ATLAS_STYLE } from '../src/lib/map-style/index.js';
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

  it('lists countryside site markers under Points of Interest, after the settlement markers, and keeps only land-use swatches under Economy', () => {
    const ruralIds = ['rural-site-agriculture', 'rural-site-orchard', 'rural-site-livestock', 'rural-site-mining', 'rural-site-industry'];
    const legend = mapLegend(CLEAN_ATLAS_STYLE, DEFAULT_TRANSPORT_TECH);

    const pointsOfInterest = legend.find((s) => s.id === 'settlements')!;
    expect(pointsOfInterest.title).toBe('Points of Interest');
    const settlementIds = pointsOfInterest.entries.map((e) => e.id);
    expect(settlementIds.slice(-ruralIds.length)).toEqual(ruralIds);
    expect(settlementIds.slice(0, -ruralIds.length).every((id) => id.startsWith('settlement-'))).toBe(true);

    const economyIds = legend.find((s) => s.id === 'land-use')!.entries.map((e) => e.id);
    expect(economyIds).toEqual(RURAL_LAND_USE_SPECS.map((spec) => `land-use-${spec.kind}`));
    expect(legend.filter((s) => s.id !== 'settlements').flatMap((s) => s.entries).some((e) => e.id.startsWith('rural-site-'))).toBe(false);
  });

  it('lists each countryside site marker only while the map layer that draws it is shown', () => {
    const hidden = (ids: string[]) => {
      const style = structuredClone(CLEAN_ATLAS_STYLE);
      for (const layer of style.layers) if (ids.includes(layer.id)) layer.visible = false;
      return mapLegend(style, DEFAULT_TRANSPORT_TECH).find((s) => s.id === 'settlements')!.entries.map((e) => e.id);
    };
    expect(hidden(['mines-quarries'])).not.toContain('rural-site-mining');
    expect(hidden(['mines-quarries'])).toContain('rural-site-agriculture');
    const noRuralSites = hidden(['rural-sites']);
    expect(noRuralSites.filter((id) => id.startsWith('rural-site-'))).toEqual(['rural-site-mining']);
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
