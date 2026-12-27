// Expected values come from outside the code. If a test fails, fix the code or change the spec
// first. Do not edit a value to match the output.
// - Unit conversions: 1 m = 3.28084 ft, 1 in = 25.4 mm, 1 mi = 1.609344 km, F = C x 9/5 + 32.
// - Scale bar: Web Mercator ground resolution at the equator for 512 px tiles; cartographic scale
//   bars use lengths of 1, 2 or 5 times a power of ten.
// - docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md, sections 10.2
//   and 10.7: country and city labels switch separately; a transport technology that is off in
//   the world has no overlay, no layer and no travel speed.
// - docs/superpowers/specs/2026-11-20-city-level-tile-rendering-design.md, section 3.1: the City
//   Labels overlay also switches the small in-city labels.
// - docs/superpowers/specs/2026-11-17-atlas-tabs-design.md, sections 3 to 5: travel modes, default
//   speeds, speed units, count and speed input rules.
// - Owner rulings are cited beside the tests they back.
import { describe, expect, it } from 'vitest';
import { BIOMES, CANONICAL_LANDMASS_TEMPLATES, EARTH_RADIUS_METERS, type Settlement, type TransportTechParams } from '@fantasy-maps/core';
import {
  CLEAN_ATLAS_STYLE,
  HYPSOMETRIC_RELIEF_STYLE,
  type MapStyleSpec,
} from '../src/lib/map-style/index.js';
import { ViewportCamera } from '../src/lib/renderer/camera.js';
import { worldSettingsSlice } from '../src/lib/persistence/slices/index';
import {
  applyOverlayVisibility,
  applyTransportTechToStyle,
  BIOME_GUIDE_ENTRIES,
  CARTOGRAPHIC_OVERLAYS,
  computeScaleBar,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  displayToKmh,
  formatElevation,
  formatMapWidth,
  formatPrecipitation,
  formatTemperature,
  getVisibleOverlays,
  getVisibleTravelModes,
  isOverlayChecked,
  kmhToDisplay,
  LANDMASS_TEMPLATE_OPTIONS,
  parseCountDraft,
  parseSeedDraft,
  parseSpeedDraft,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  styleUsesTimeUniform,
  TRAVEL_MODES,
} from '../src/lib/studioHelpers.js';

describe('unit formatting', () => {
  it('elevation is shown in whole metres or whole feet', () => {
    expect(formatElevation(1420, 'metric')).toBe('1,420 m');
    expect(formatElevation(1420, 'imperial')).toBe('4,659 ft');
    expect(formatElevation(0, 'metric')).toBe('0 m');
    expect(formatElevation(0, 'imperial')).toBe('0 ft');
    expect(formatElevation(-100, 'metric')).toBe('-100 m');
    expect(formatElevation(-100, 'imperial')).toBe('-328 ft');
  });

  it('temperature is shown to one decimal place in °C or °F', () => {
    expect(formatTemperature(14.2, 'celsius')).toBe('14.2°C');
    expect(formatTemperature(14.2, 'fahrenheit')).toBe('57.6°F');
    expect(formatTemperature(0, 'celsius')).toBe('0.0°C');
    expect(formatTemperature(0, 'fahrenheit')).toBe('32.0°F');
    expect(formatTemperature(-5, 'fahrenheit')).toBe('23.0°F');
  });

  it('yearly rainfall is shown in whole millimetres or in inches to one decimal place', () => {
    expect(formatPrecipitation(840, 'metric')).toBe('840 mm/yr');
    expect(formatPrecipitation(1450, 'metric')).toBe('1,450 mm/yr');
    expect(formatPrecipitation(840, 'imperial')).toBe('33.1 in/yr');
    expect(formatPrecipitation(254, 'imperial')).toBe('10.0 in/yr');
  });

  it('map width is shown in whole kilometres or whole miles', () => {
    expect(formatMapWidth(3200, 'metric')).toBe('3,200 km');
    expect(formatMapWidth(3200, 'imperial')).toBe('1,988 mi');
    expect(formatMapWidth(500, 'metric')).toBe('500 km');
    expect(formatMapWidth(500, 'imperial')).toBe('311 mi');
  });
});

describe('scale bar', () => {
  it('the metres per pixel are those of the equator at that zoom, whatever the latitude on screen', () => {
    const atOverview = computeScaleBar(4.2, 120, EARTH_RADIUS_METERS, 'metric');
    expect(atOverview.label).toMatch(/^\d+ (m|km)$/);
    expect(atOverview.widthPx).toBeGreaterThanOrEqual(45);
    expect(atOverview.widthPx).toBeLessThanOrEqual(120);

    // Exact spherical equatorial resolution (zoom-only, independent of any latitude)
    const expectedEquatorialMpp = (2 * Math.PI * EARTH_RADIUS_METERS) / (512 * 2 ** 4.2);
    expect(atOverview.metersPerPx).toBeCloseTo(expectedEquatorialMpp, 6);

    const zoomedIn = computeScaleBar(14.5, 120, EARTH_RADIUS_METERS, 'metric');
    expect(zoomedIn.snappedMeters).toBeLessThan(1000);
    expect(zoomedIn.label).toMatch(/^\d+ m$/);
  });

  it('at every zoom the bar is 45 to 120 px long and labelled 1, 2 or 5 times a power of ten, in both unit systems', () => {
    const is125Step = (n: number): boolean => {
      const exp = Math.floor(Math.log10(n) + 1e-9);
      const mantissa = Math.round((n / 10 ** exp) * 1000) / 1000;
      return mantissa === 1 || mantissa === 2 || mantissa === 5;
    };

    for (let z = 2.0; z <= 17.0; z += 0.45) {
      const metric = computeScaleBar(z, 120, EARTH_RADIUS_METERS, 'metric');
      const [mNumStr, mUnit] = metric.label.split(' ');
      expect(['m', 'km']).toContain(mUnit);
      expect(is125Step(Number(mNumStr))).toBe(true);
      expect(metric.widthPx).toBeGreaterThanOrEqual(45);
      expect(metric.widthPx).toBeLessThanOrEqual(120);

      const imperial = computeScaleBar(z, 120, EARTH_RADIUS_METERS, 'imperial');
      const [iNumStr, iUnit] = imperial.label.split(' ');
      expect(['ft', 'mi']).toContain(iUnit);
      const iVal = Number(iNumStr);
      expect(is125Step(iVal)).toBe(true);
      expect(imperial.widthPx).toBeGreaterThanOrEqual(45);
      expect(imperial.widthPx).toBeLessThanOrEqual(120);

      // Verify exact widthPx corresponds to snapped ft / mi converted back to meters
      const expectedFeet = iUnit === 'mi' ? iVal * 5280 : iVal;
      const expectedMeters = expectedFeet / 3.28084;
      expect(imperial.widthPx).toBe(Math.round(expectedMeters / imperial.metersPerPx));
    }
  });

  it('the imperial bar is labelled in miles when zoomed out and in feet at street level', () => {
    const regional = computeScaleBar(5.0, 120, EARTH_RADIUS_METERS, 'imperial');
    expect(regional.label).toMatch(/^\d+ mi$/);

    const street = computeScaleBar(15.0, 120, EARTH_RADIUS_METERS, 'imperial');
    expect(street.label).toMatch(/^\d+ ft$/);
  });
});

describe('new map seed', () => {
  it('a new seed is a six-digit whole number and never the seed already in use', () => {
    const next = pickNextWorldSeed(2026, () => 0.5);
    expect(Number.isInteger(next)).toBe(true);
    expect(next).toBeGreaterThanOrEqual(100_000);
    expect(next).toBeLessThanOrEqual(999_999);
    expect(next).not.toBe(2026);

    const colliding = 100_000;
    const avoided = pickNextWorldSeed(colliding, () => 0.0);
    expect(avoided).not.toBe(colliding);
    expect(avoided).toBeGreaterThanOrEqual(100_000);
  });
});

describe('landmass picker', () => {
  it('offers every canonical landmass template, in the canonical order', () => {
    expect(LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id)).toEqual([...CANONICAL_LANDMASS_TEMPLATES]);
  });
});

describe('map overlays', () => {
  const overlay = (id: string) => CARTOGRAPHIC_OVERLAYS.find((o) => o.id === id);
  const layerVisible = (style: MapStyleSpec, id: string) => style.layers.find((l) => l.id === id)?.visible;
  const allTech: TransportTechParams = worldSettingsSlice.value.transportTech;
  const railOnly: TransportTechParams = { ...allTech, rail: true, airship: false, teleportation: false };

  it.each(['map-ocean', 'landmass', 'lakes', 'rivers', 'coastlines', 'map-frame'])(
    'no overlay switch can hide the %s layer, which the map cannot do without',
    (layerId) => {
      expect(CARTOGRAPHIC_OVERLAYS.flatMap((o) => o.layerIds)).not.toContain(layerId);
    },
  );

  // Owner, 2026-11-19: a Train Routes layer showing the services over the rail.
  // Owner, 2026-11-20: a cell overlay, to see what the generator reasons on.
  it.each(['train-routes', 'cells'])('there is a %s overlay', (id) => {
    expect(overlay(id)).toBeDefined();
  });

  it('the City Labels overlay switches the city names and the small in-city labels together', () => {
    expect(overlay('city-labels')?.layerIds).toEqual(['city-labels', 'city-micro-labels']);
  });

  it('Political style defaults to showing Rail (but not Train Routes) when rail is enabled, and hides Rail when rail is disabled', () => {
    expect(isOverlayChecked(CLEAN_ATLAS_STYLE, 'trains')).toBe(true);
    expect(isOverlayChecked(CLEAN_ATLAS_STYLE, 'train-routes')).toBe(false);

    const withRail = applyTransportTechToStyle(CLEAN_ATLAS_STYLE, railOnly);
    expect(
      ['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details', 'rail-services'].map(
        (id) => layerVisible(withRail, id),
      ),
    ).toEqual([true, true, true, true, false]);

    const withoutRail = applyTransportTechToStyle(CLEAN_ATLAS_STYLE, { ...railOnly, rail: false });
    expect(
      ['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details', 'rail-services'].map(
        (id) => layerVisible(withoutRail, id),
      ),
    ).toEqual([false, false, false, false, false]);
  });

  it.each([
    ['trains', ['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details']],
    ['airships', ['airships']],
    ['teleportation', ['teleportation']],
  ])('turning the %s overlay on shows its layers and leaves the other transport overlays off', (overlayId, expectedLayers) => {
    const style = structuredClone(HYPSOMETRIC_RELIEF_STYLE);
    expect(applyOverlayVisibility(style, overlayId, true)).toEqual(expectedLayers);
    for (const lid of expectedLayers) {
      expect(layerVisible(style, lid)).toBe(true);
    }
    const checked = ['trains', 'airships', 'teleportation'].filter((id) => isOverlayChecked(style, id));
    expect(checked).toEqual([overlayId]);
    applyOverlayVisibility(style, overlayId, false);
    for (const lid of expectedLayers) {
      expect(layerVisible(style, lid)).toBe(false);
    }
  });

  it('hiding country labels leaves city labels showing', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(style, 'country-labels', false);
    expect(isOverlayChecked(style, 'country-labels')).toBe(false);
    expect(isOverlayChecked(style, 'city-labels')).toBe(true);
    expect(layerVisible(style, 'city-micro-labels')).toBe(true);
  });

  it('hiding city labels hides the small in-city labels too, and leaves country labels showing', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    applyOverlayVisibility(style, 'city-labels', false);
    expect(layerVisible(style, 'city-labels')).toBe(false);
    expect(layerVisible(style, 'city-micro-labels')).toBe(false);
    expect(isOverlayChecked(style, 'country-labels')).toBe(true);
  });

  it('switching relief shading on the Topographic style brings a hidden land layer back', () => {
    const style = structuredClone(HYPSOMETRIC_RELIEF_STYLE);
    style.layers.find((l) => l.id === 'landmass')!.visible = false;
    applyOverlayVisibility(style, 'terrain', false);
    expect(layerVisible(style, 'terrain')).toBe(false);
    expect(layerVisible(style, 'landmass')).toBe(true);
  });

  it('a world without airships or teleportation offers no overlay for them, but keeps rail and roads', () => {
    const offered = getVisibleOverlays(railOnly).map((o) => o.id);
    expect(offered).toEqual(expect.arrayContaining(['trains', 'routes']));
    expect(offered).not.toContain('airships');
    expect(offered).not.toContain('teleportation');
  });

  it('a layer of a technology the world lacks is drawn hidden, while the saved switch stays on for when it returns', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    for (const id of ['trains', 'airships', 'teleportation']) applyOverlayVisibility(style, id, true);

    const drawn = applyTransportTechToStyle(style, railOnly);
    expect(['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details', 'airships', 'teleportation'].map((id) => layerVisible(drawn, id))).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    const noRail = applyTransportTechToStyle(style, { ...railOnly, rail: false });
    expect(['rails', 'city-rail-ground', 'city-rail-tracks', 'city-rail-details'].map((id) => layerVisible(noRail, id))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(['airships', 'teleportation'].map((id) => layerVisible(style, id))).toEqual([true, true]);
  });

  it('a world without airships offers no airship travel speed, but keeps rail and sea', () => {
    const modes = getVisibleTravelModes(railOnly);
    expect(modes).toEqual(expect.arrayContaining(['rail', 'sea']));
    expect(modes).not.toContain('airship');
  });
});

describe('animation', () => {
  it('a style needs redrawing every frame only when marked animated', () => {
    const animated: MapStyleSpec = {
      ...structuredClone(CLEAN_ATLAS_STYLE),
      animated: true,
    };
    expect(styleUsesTimeUniform(CLEAN_ATLAS_STYLE)).toBe(false);
    expect(styleUsesTimeUniform(animated)).toBe(true);
  });
});

describe('places on screen', () => {
  const camera = new ViewportCamera({ centerLon: 0, centerLat: 41, zoom: 5.25, widthPx: 1440, heightPx: 900 });

  it('the place the camera is centred on is drawn at the middle of the screen', () => {
    const [x, y] = projectLonLatToScreen(0, 41, camera);
    expect(x).toBeCloseTo(720, 5);
    expect(y).toBeCloseTo(450, 5);
  });

  it('a place is drawn at the screen point that the camera maps back to that place', () => {
    const [x, y] = projectLonLatToScreen(6.4, 44.2, camera);
    const [lon, lat] = camera.screenToLonLat(x, y);
    expect(lon).toBeCloseTo(6.4, 5);
    expect(lat).toBeCloseTo(44.2, 5);
  });

  it('the settlement picked for the inspector is one not covered by the side panel', () => {
    // The side panel covers the left 336 px; x = 150 is under it, x = 820 is clear.
    const [hiddenLon, hiddenLat] = camera.screenToLonLat(150, 300);
    const [clearLon, clearLat] = camera.screenToLonLat(820, 460);
    // Only the fields the picker reads are filled in; core has no settlement builder to use here.
    const settlements = [
      { id: 1, name: 'Occludedburgh', lon: hiddenLon, lat: hiddenLat, administrativeTier: 'capital' },
      { id: 2, name: 'Clearhaven', lon: clearLon, lat: clearLat, administrativeTier: 'capital' },
    ] as unknown as Settlement[];
    expect(pickCanvasInspectableSettlement(settlements, camera, 336)?.name).toBe('Clearhaven');
  });

  it('the settlement picked for the inspector is one not covered by an open panel', () => {
    // A panel docked right covers x 1068..1428; x = 1173 is under it, x = 820 is clear.
    const [hiddenLon, hiddenLat] = camera.screenToLonLat(1173, 547);
    const [clearLon, clearLat] = camera.screenToLonLat(820, 460);
    const settlements = [
      { id: 1, name: 'Underpanel', lon: hiddenLon, lat: hiddenLat, administrativeTier: 'capital' },
      { id: 2, name: 'Clearhaven', lon: clearLon, lat: clearLat, administrativeTier: 'capital' },
    ] as unknown as Settlement[];
    const docked = { left: 1068, top: 300, right: 1428, bottom: 720 };
    expect(pickCanvasInspectableSettlement(settlements, camera, 336, [docked])?.name).toBe('Clearhaven');
  });
});

describe('biome guide', () => {
  it('has an entry for every biome, in biome order', () => {
    expect(BIOME_GUIDE_ENTRIES.map((b) => b.id)).toEqual([...BIOMES]);
  });

  it.each(BIOME_GUIDE_ENTRIES.map((entry) => [entry.id, entry] as const))(
    'the %s entry has a name, a hex colour swatch and one sentence of 40 to 140 characters',
    (_id, entry) => {
      expect(entry.label.length).toBeGreaterThan(2);
      expect(entry.swatchHex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(entry.description).toMatch(/^.{39,139}\.$/);
    },
  );
});

describe('travel speeds', () => {
  it('the modes and their default speeds in km/h are those of the Units tab design, in its order', () => {
    expect(TRAVEL_MODES.map((mode) => [mode, DEFAULT_TRAVEL_SPEEDS_KMH[mode]])).toEqual([
      ['sea', 9],
      ['river', 6],
      ['trail', 4],
      ['unpaved-road', 5],
      ['paved-road', 7],
      ['rail', 60],
      ['airship', 90],
    ]);
  });

  it.each([
    [60, 'metric', 60],
    [12.6, 'metric', 13],
    [60, 'imperial', 37],
    [1, 'imperial', 1],
  ] as const)('%f km/h is shown as %s %i (a whole number)', (kmh, unit, shown) => {
    expect(kmhToDisplay(kmh, unit)).toBe(shown);
  });

  it('10 mph is stored as 16.09344 km/h, and 10 km/h as it is', () => {
    expect(displayToKmh(10, 'imperial')).toBeCloseTo(16.09344, 5);
    expect(displayToKmh(10, 'metric')).toBe(10);
  });
});

describe('typed counts (1 to 64 here)', () => {
  it.each([
    ['12', 12],
    [' 7 ', 7],
    ['1', 1],
    ['64', 64],
  ])('%j is taken as a whole number in range', (d, n) => expect(parseCountDraft(d, 1, 64)).toBe(n));

  it.each(['', '0', '65', '2.5', 'abc', '-3'])('%j is refused', (d) =>
    expect(parseCountDraft(d, 1, 64)).toBeNull(),
  );
});

// A seed is a whole number from 0 to 4294967295 (the world settings rule). What is typed in the
// Seed box becomes the seed only when it is one: an emptied box leaves the seed as it was.
describe('typed seeds', () => {
  it.each([
    ['4242', 4242],
    [' 7 ', 7],
    ['0', 0],
    ['4294967295', 4294967295],
  ])('%j is taken as the seed', (d, n) => expect(parseSeedDraft(d)).toBe(n));

  it.each(['', '   ', 'abc', '-3'])('%j is not a seed', (d) => expect(parseSeedDraft(d)).toBeNull());
});

describe('typed travel speeds', () => {
  it.each([
    ['60', 60],
    [' 12.6 ', 13],
    ['1', 1],
    ['2000', 2000],
  ])('%j km/h is taken as a whole speed in range', (d, kmh) => expect(parseSpeedDraft(d, 'metric')).toBe(kmh));

  it('a speed typed in mph is stored in km/h', () => {
    expect(parseSpeedDraft('100', 'imperial')).toBeCloseTo(160.9344, 6);
  });

  it.each(['', '   ', 'abc', '0', '-5', '0.4', '2000.6', '99999', 'Infinity', 'NaN'])(
    '%j km/h is refused',
    (d) => expect(parseSpeedDraft(d, 'metric')).toBeNull(),
  );

  it('the allowed range is checked in km/h, after rounding and converting what was typed', () => {
    // 1300 mph ≈ 2092 km/h → out of range; 1200 mph ≈ 1931 km/h → in range.
    expect(parseSpeedDraft('1300', 'imperial')).toBeNull();
    expect(parseSpeedDraft('1200', 'imperial')).toBeCloseTo(1200 * 1.609344, 6);
    // 0.4 mph rounds to 0 < 1 → rejected.
    expect(parseSpeedDraft('0.4', 'imperial')).toBeNull();
  });
});
