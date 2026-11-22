import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  CANONICAL_LANDMASS_TEMPLATES,
  CLIMATE_BAND_IDS,
  computeWorldBounds,
  EARTH_RADIUS_METERS,
  MAP_ASPECT_IDS,
  MAP_ASPECT_PRESETS,
  MAP_FORMAT_IDS,
  resolveAspectId,
  type Settlement,
} from '@fantasy-maps/core';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  ViewportCamera,
  type MapStyleSpec,
} from '@fantasy-maps/renderer';
import * as studioHelpers from '../src/lib/studioHelpers.js';
import {
  applyOverlayVisibility,
  applyTransportTechToStyle,
  CARTOGRAPHIC_OVERLAYS,
  computeScaleBar,
  DEFAULT_TRAVEL_SPEEDS_KMH,
  displayToKmh,
  effectiveLayerVisibility,
  formatElevation,
  formatMapWidth,
  formatPrecipitation,
  formatSpeedUnit,
  formatTemperature,
  getVisibleOverlays,
  getVisibleTravelModes,
  isOverlayChecked,
  KM_PER_MILE,
  kmhToDisplay,
  LANDMASS_TEMPLATE_OPTIONS,
  MAX_TRAVEL_SPEED_KMH,
  MIN_TRAVEL_SPEED_KMH,
  parseCountDraft,
  parseSpeedDraft,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  styleUsesTimeUniform,
  TRAVEL_MODE_LABELS,
  TRAVEL_MODES,
} from '../src/lib/studioHelpers.js';

function getHypsometricFixture(): MapStyleSpec {
  const fromBuiltIn = BUILT_IN_STYLES.find((s) => s.id === 'hypsometric-relief');
  if (fromBuiltIn) {
    return structuredClone(fromBuiltIn);
  }
  return {
    id: 'hypsometric-relief',
    name: 'Topographic',
    backgroundColor: [0.22, 0.39, 0.62, 1.0],
    layers: [
      { id: 'map-ocean', source: 'map-bounds', primitive: 'polygon', visible: true },
      { id: 'landmass', source: 'landmass', primitive: 'polygon', visible: true },
      { id: 'terrain', source: 'terrain', primitive: 'terrain-field', visible: true },
      { id: 'lakes', source: 'lakes', primitive: 'polygon', visible: true },
      { id: 'rivers', source: 'rivers', primitive: 'line', visible: true },
      { id: 'coastlines', source: 'coastlines', primitive: 'line', visible: true },
      { id: 'city-micro-labels', source: 'city-micro-labels', primitive: 'symbol', visible: true },
      { id: 'country-labels', source: 'country-labels', primitive: 'symbol', visible: true },
      { id: 'city-labels', source: 'city-labels', primitive: 'symbol', visible: true },
      { id: 'map-frame', source: 'map-frame', primitive: 'line', visible: true },
    ],
  };
}

function getStyleWithTransitFixture(): MapStyleSpec {
  const base = structuredClone(CLEAN_ATLAS_STYLE);
  for (const id of ['rails', 'airships', 'teleportation']) {
    if (!base.layers.some((l) => l.id === id)) {
      base.layers.push({
        id,
        source: id,
        primitive: 'line',
        visible: false,
      });
    }
  }
  return base;
}

describe('Unit formatters (Metric vs Imperial, Celsius vs Fahrenheit)', () => {
  it('formats elevation in meters and feet', () => {
    expect(formatElevation(1420, 'metric')).toBe('1,420 m');
    expect(formatElevation(1420, 'imperial')).toBe('4,659 ft');
    expect(formatElevation(0, 'metric')).toBe('0 m');
    expect(formatElevation(0, 'imperial')).toBe('0 ft');
    expect(formatElevation(-100, 'metric')).toBe('-100 m');
    expect(formatElevation(-100, 'imperial')).toBe('-328 ft');
  });

  it('formats temperature in °C and °F to 1 decimal place', () => {
    expect(formatTemperature(14.2, 'celsius')).toBe('14.2°C');
    expect(formatTemperature(14.2, 'fahrenheit')).toBe('57.6°F');
    expect(formatTemperature(0, 'celsius')).toBe('0.0°C');
    expect(formatTemperature(0, 'fahrenheit')).toBe('32.0°F');
    expect(formatTemperature(-5, 'fahrenheit')).toBe('23.0°F');
  });

  it('formats annual precipitation in mm/yr and in/yr', () => {
    expect(formatPrecipitation(840, 'metric')).toBe('840 mm/yr');
    expect(formatPrecipitation(1450, 'metric')).toBe('1,450 mm/yr');
    expect(formatPrecipitation(840, 'imperial')).toBe('33.1 in/yr');
    expect(formatPrecipitation(254, 'imperial')).toBe('10.0 in/yr');
  });

  it('formats map width in km and miles', () => {
    expect(formatMapWidth(3200, 'metric')).toBe('3,200 km');
    expect(formatMapWidth(3200, 'imperial')).toBe('1,988 mi');
    expect(formatMapWidth(500, 'metric')).toBe('500 km');
    expect(formatMapWidth(500, 'imperial')).toBe('311 mi');
  });
});

describe('Scale bar calculation (ScaleHud)', () => {
  it('computes snapped 1-2-5 metric scale from zoom-only equatorial ground resolution', () => {
    const atOverview = computeScaleBar(4.2, 120, EARTH_RADIUS_METERS, 'metric');
    expect(atOverview.label).toMatch(/^\d+ (m|km)$/);
    expect(atOverview.widthPx).toBeGreaterThanOrEqual(45);
    expect(atOverview.widthPx).toBeLessThanOrEqual(120);
    expect(atOverview.barWidthPx).toBe(atOverview.widthPx);
    expect(atOverview.widthPx).toBe(Math.round(atOverview.snappedMeters / atOverview.metersPerPx));

    // Exact spherical equatorial resolution (zoom-only, independent of any latitude)
    const expectedEquatorialMpp = (2 * Math.PI * EARTH_RADIUS_METERS) / (512 * 2 ** 4.2);
    expect(atOverview.metersPerPx).toBeCloseTo(expectedEquatorialMpp, 6);

    const zoomedIn = computeScaleBar(14.5, 120, EARTH_RADIUS_METERS, 'metric');
    expect(zoomedIn.snappedMeters).toBeLessThan(1000);
    expect(zoomedIn.label).toMatch(/^\d+ m$/);
  });

  it('uses clean 1-2-5 * 10^n distances across wide zoom range in both metric and imperial', () => {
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

  it('switches imperial scale bar from miles at regional zoom to feet at street zoom', () => {
    const regional = computeScaleBar(5.0, 120, EARTH_RADIUS_METERS, 'imperial');
    expect(regional.label).toMatch(/^\d+ mi$/);

    const street = computeScaleBar(15.0, 120, EARTH_RADIUS_METERS, 'imperial');
    expect(street.label).toMatch(/^\d+ ft$/);
  });
});

describe('Deterministic seed rolling', () => {
  it('picks a 6-digit integer seed different from current seed', () => {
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

describe('Canonical landmass templates, formats, orientations & climate bounds', () => {
  it('exposes all 14 canonical landmass templates with cartographic labels', () => {
    expect(LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id)).toEqual([...CANONICAL_LANDMASS_TEMPLATES]);
    expect(MAP_FORMAT_IDS).toEqual(['16:9', '4:3', 'a4', 'letter']);
    expect(CLIMATE_BAND_IDS).toEqual([
      'polar',
      'subarctic',
      'temperate',
      'subtropical',
      'tropical',
      'equatorial',
      'tropical-south',
      'subtropical-south',
      'temperate-south',
      'subantarctic',
      'polar-south',
    ]);
  });

  it('computes distinct geographic bounds across formats, orientations, map widths, and climate bands', () => {
    expect(MAP_ASPECT_PRESETS.map((p) => p.id)).toEqual([...MAP_ASPECT_IDS]);
    const bLandscape = computeWorldBounds({
      aspect: resolveAspectId('16:9', 'landscape'),
      mapWidthKm: 3200,
      climateBand: 'temperate',
    });
    const bPortrait = computeWorldBounds({
      aspect: resolveAspectId('16:9', 'portrait'),
      mapWidthKm: 3200,
      climateBand: 'temperate',
    });
    const bTropical = computeWorldBounds({
      aspect: '16:9',
      mapWidthKm: 1600,
      climateBand: 'tropical',
    });

    // Same mapWidthKm at same climateBand produces identical east-west span, while portrait has taller north-south span
    expect(bLandscape.maxLon - bLandscape.minLon).toBeCloseTo(
      bPortrait.maxLon - bPortrait.minLon,
      2,
    );
    expect(bPortrait.maxLat - bPortrait.minLat).toBeGreaterThan(
      bLandscape.maxLat - bLandscape.minLat,
    );
    expect(bLandscape.maxLon - bLandscape.minLon).toBeGreaterThan(
      bTropical.maxLon - bTropical.minLon,
    );
    expect((bTropical.minLat + bTropical.maxLat) / 2).toBeLessThan(
      (bLandscape.minLat + bLandscape.maxLat) / 2,
    );
  });
});

describe('Cartographic overlays & new transit modes', () => {
  it('exposes cartographic overlays plus trains, airships, and teleportation while excluding structural layers (including rivers & lakes)', () => {
    const ids = CARTOGRAPHIC_OVERLAYS.map((o) => o.id);
    expect(ids).toEqual([
      'polities',
      'borders',
      'biomes',
      'terrain',
      'routes',
      'country-labels',
      'city-labels',
      'trains',
      // Owner, 2026-11-19: a Train Routes layer showing the services over the rail.
      'train-routes',
      'airships',
      'teleportation',
      // Owner, 2026-11-20: a cell overlay with numbers, to see what the generator reasons on.
      'cells',
    ]);

    expect(CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'country-labels')).toMatchObject({
      id: 'country-labels',
      label: 'Country Labels',
      inputId: 'overlay-toggle-country-labels',
      inputName: 'overlayCountryLabels',
      testId: 'overlay-toggle-country-labels',
      layerIds: ['country-labels'],
    });
    expect(CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'city-labels')).toMatchObject({
      id: 'city-labels',
      label: 'City Labels',
      inputId: 'overlay-toggle-city-labels',
      inputName: 'overlayCityLabels',
      testId: 'overlay-toggle-city-labels',
      layerIds: ['city-labels', 'city-micro-labels'],
    });

    expect(CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'trains')).toMatchObject({
      id: 'trains',
      label: 'Rail',
      testId: 'overlay-toggle-trains',
      layerIds: ['rails'],
    });
    expect(CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'airships')).toMatchObject({
      id: 'airships',
      label: 'Airships',
      testId: 'overlay-toggle-airships',
      layerIds: ['airships'],
    });
    expect(CARTOGRAPHIC_OVERLAYS.find((o) => o.id === 'teleportation')).toMatchObject({
      id: 'teleportation',
      label: 'Teleportation',
      testId: 'overlay-toggle-teleportation',
      layerIds: ['teleportation'],
    });

    const exposedLayerIds = new Set(CARTOGRAPHIC_OVERLAYS.flatMap((o) => o.layerIds));
    for (const structural of [
      'map-ocean',
      'ocean',
      'landmass',
      'lakes',
      'rivers',
      'coastlines',
      'map-frame',
    ]) {
      expect(exposedLayerIds.has(structural)).toBe(false);
    }
  });

  it('keeps transit overlays unchecked by default and toggles them cleanly', () => {
    const style = getStyleWithTransitFixture();
    expect(isOverlayChecked(style, 'trains')).toBe(false);
    expect(isOverlayChecked(style, 'airships')).toBe(false);
    expect(isOverlayChecked(style, 'teleportation')).toBe(false);

    expect(applyOverlayVisibility(style, 'trains', true)).toEqual(['rails']);
    expect(isOverlayChecked(style, 'trains')).toBe(true);
    expect(isOverlayChecked(style, 'airships')).toBe(false);

    expect(applyOverlayVisibility(style, 'airships', true)).toEqual(['airships']);
    expect(isOverlayChecked(style, 'airships')).toBe(true);

    expect(applyOverlayVisibility(style, 'teleportation', true)).toEqual(['teleportation']);
    expect(isOverlayChecked(style, 'teleportation')).toBe(true);
  });

  it('toggles Country Labels and City Labels independently (with City Labels gating city-labels + city-micro-labels)', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    expect(isOverlayChecked(style, 'country-labels')).toBe(true);
    expect(isOverlayChecked(style, 'city-labels')).toBe(true);

    const countryChanged = applyOverlayVisibility(style, 'country-labels', false);
    expect(countryChanged).toEqual(['country-labels']);
    expect(style.layers.find((l) => l.id === 'country-labels')?.visible).toBe(false);
    expect(style.layers.find((l) => l.id === 'city-labels')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'city-micro-labels')?.visible).toBe(true);
    expect(isOverlayChecked(style, 'country-labels')).toBe(false);
    expect(isOverlayChecked(style, 'city-labels')).toBe(true);

    const cityChanged = applyOverlayVisibility(style, 'city-labels', false);
    expect(cityChanged).toEqual(['city-labels', 'city-micro-labels']);
    expect(style.layers.find((l) => l.id === 'city-labels')?.visible).toBe(false);
    expect(style.layers.find((l) => l.id === 'city-micro-labels')?.visible).toBe(false);
    expect(isOverlayChecked(style, 'city-labels')).toBe(false);
  });

  it('ensures landmass stays visible when toggling Relief Shading on hypsometric-relief', () => {
    const style = getHypsometricFixture();
    const landmassLayer = style.layers.find((l) => l.id === 'landmass')!;
    landmassLayer.visible = false;

    const mutated = applyOverlayVisibility(style, 'terrain', false);
    expect(style.layers.find((l) => l.id === 'terrain')?.visible).toBe(false);
    expect(style.layers.find((l) => l.id === 'landmass')?.visible).toBe(true);
    expect(mutated).toContain('landmass');
  });

  it('filters transit overlays and forces disabled transport layers hidden without mutating style', () => {
    const visible = getVisibleOverlays({ rail: true, airship: false, teleportation: false }).map(
      (o) => o.id,
    );
    expect(visible).toContain('trains');
    expect(visible).not.toContain('airships');
    expect(visible).not.toContain('teleportation');
    expect(visible).toContain('routes');

    const tech = { rail: true, airship: false, teleportation: false };
    expect(effectiveLayerVisibility('rails', true, tech)).toBe(true);
    expect(effectiveLayerVisibility('rails', false, tech)).toBe(false);
    expect(effectiveLayerVisibility('airships', true, tech)).toBe(false);
    expect(effectiveLayerVisibility('teleportation', true, tech)).toBe(false);
    expect(effectiveLayerVisibility('routes', true, tech)).toBe(true);

    const style = getStyleWithTransitFixture();
    applyOverlayVisibility(style, 'trains', true);
    applyOverlayVisibility(style, 'airships', true);
    applyOverlayVisibility(style, 'teleportation', true);

    const effective = applyTransportTechToStyle(style, tech);
    expect(effective.layers.find((l) => l.id === 'rails')?.visible).toBe(true);
    expect(effective.layers.find((l) => l.id === 'airships')?.visible).toBe(false);
    expect(effective.layers.find((l) => l.id === 'teleportation')?.visible).toBe(false);
    // Saved preference on the source style stays intact when re-enabled later.
    expect(style.layers.find((l) => l.id === 'airships')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'teleportation')?.visible).toBe(true);

    const visibleModes = getVisibleTravelModes(tech);
    expect(visibleModes).toContain('rail');
    expect(visibleModes).not.toContain('airship');
    expect(visibleModes).toContain('sea');
  });
});

describe('Time uniform check & canvas settlement projection helpers', () => {
  it('retains styleUsesTimeUniform without legacy custom shader studio mutators', () => {
    expect('SHADER_PRESETS' in studioHelpers).toBe(false);
    expect(styleUsesTimeUniform(CLEAN_ATLAS_STYLE)).toBe(false);
    const animatedStyle: MapStyleSpec = {
      ...structuredClone(CLEAN_ATLAS_STYLE),
      postProcess: [
        {
          id: 'test-wave',
          enabled: true,
          fragmentShader:
            '#version 300 es\nprecision highp float;\nin vec2 v_uv;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(sin(u_time)); }',
        },
      ],
    };
    expect(styleUsesTimeUniform(animatedStyle)).toBe(true);
  });

  it('projects (lon, lat) to exact ViewportCamera CSS screen coordinates', () => {
    const camera = new ViewportCamera({
      centerLon: 0,
      centerLat: 41,
      zoom: 5.25,
      widthPx: 1440,
      heightPx: 900,
    });

    const [cx, cy] = projectLonLatToScreen(0, 41, camera);
    expect(cx).toBeCloseTo(720, 5);
    expect(cy).toBeCloseTo(450, 5);

    const [sx, sy] = projectLonLatToScreen(6.4, 44.2, camera);
    const [roundLon, roundLat] = camera.screenToLonLat(sx, sy);
    expect(roundLon).toBeCloseTo(6.4, 5);
    expect(roundLat).toBeCloseTo(44.2, 5);

    const [westLon, westLat] = camera.screenToLonLat(150, 300);
    const [eastLon, eastLat] = camera.screenToLonLat(820, 460);
    const fakeSettlements = [
      { id: 1, name: 'Occludedburgh', lon: westLon, lat: westLat, administrativeTier: 'capital' },
      { id: 2, name: 'Clearhaven', lon: eastLon, lat: eastLat, administrativeTier: 'capital' },
    ] as unknown as Settlement[];

    const picked = pickCanvasInspectableSettlement(fakeSettlements, camera, 336);
    expect(picked?.name).toBe('Clearhaven');
  });

  it('documents every canonical biome with a swatch and concise one-sentence description', () => {
    expect(studioHelpers.BIOME_GUIDE_ENTRIES.map((b) => b.id)).toEqual([...BIOMES]);
    for (const entry of studioHelpers.BIOME_GUIDE_ENTRIES) {
      expect(entry.label.length).toBeGreaterThan(2);
      expect(entry.swatchHex).toMatch(/^#[0-9a-f]{6}$/i);
      expect(entry.description.endsWith('.')).toBe(true);
      expect(entry.description.length).toBeGreaterThanOrEqual(40);
      expect(entry.description.length).toBeLessThanOrEqual(140);
    }
  });
});

describe('travel speeds', () => {
  it('lists the seven modes in display order with defaults', () => {
    expect(TRAVEL_MODES).toEqual([
      'sea',
      'river',
      'trail',
      'unpaved-road',
      'paved-road',
      'rail',
      'airship',
    ]);
    expect(DEFAULT_TRAVEL_SPEEDS_KMH).toEqual({
      sea: 9,
      river: 6,
      trail: 4,
      'unpaved-road': 5,
      'paved-road': 7,
      rail: 60,
      airship: 90,
    });
    expect(TRAVEL_MODE_LABELS).toEqual({
      sea: 'Sea',
      river: 'River',
      trail: 'Trail',
      'unpaved-road': 'Unpaved',
      'paved-road': 'Paved',
      rail: 'Rail',
      airship: 'Airship',
    });
    expect(MIN_TRAVEL_SPEED_KMH).toBe(1);
    expect(MAX_TRAVEL_SPEED_KMH).toBe(2000);
    expect(KM_PER_MILE).toBe(1.609344);
  });

  it('converts km/h to the display unit rounded to nearest integer', () => {
    expect(kmhToDisplay(60, 'metric')).toBe(60);
    expect(kmhToDisplay(12.6, 'metric')).toBe(13);
    expect(kmhToDisplay(60, 'imperial')).toBe(37);
    expect(kmhToDisplay(1, 'imperial')).toBe(1);
  });

  it('converts display values back to km/h', () => {
    expect(displayToKmh(10, 'metric')).toBe(10);
    expect(displayToKmh(10, 'imperial')).toBeCloseTo(16.09344, 5);
  });

  it('names the speed unit', () => {
    expect(formatSpeedUnit('metric')).toBe('km/h');
    expect(formatSpeedUnit('imperial')).toBe('mph');
  });
});

describe('parseCountDraft', () => {
  it.each([
    ['12', 12],
    [' 7 ', 7],
    ['1', 1],
    ['64', 64],
  ])('accepts %s', (d, n) => expect(parseCountDraft(d, 1, 64)).toBe(n));

  it.each(['', '0', '65', '2.5', 'abc', '-3'])('rejects %s', (d) =>
    expect(parseCountDraft(d, 1, 64)).toBeNull(),
  );
});

describe('parseSpeedDraft', () => {
  it.each([
    ['60', 60],
    [' 12.6 ', 13],
    ['1', 1],
    ['2000', 2000],
  ])('accepts metric %s', (d, kmh) => expect(parseSpeedDraft(d, 'metric')).toBe(kmh));

  it('converts imperial input to km/h', () => {
    expect(parseSpeedDraft('100', 'imperial')).toBeCloseTo(160.9344, 6);
  });

  it.each(['', '   ', 'abc', '0', '-5', '0.4', '2000.6', '99999', 'Infinity', 'NaN'])(
    'rejects metric %j',
    (d) => expect(parseSpeedDraft(d, 'metric')).toBeNull(),
  );

  it('applies the range after rounding and conversion to km/h', () => {
    // 1300 mph ≈ 2092 km/h → out of range; 1200 mph ≈ 1931 km/h → in range.
    expect(parseSpeedDraft('1300', 'imperial')).toBeNull();
    expect(parseSpeedDraft('1200', 'imperial')).toBeCloseTo(1200 * 1.609344, 6);
    // 0.4 mph rounds to 0 < 1 → rejected.
    expect(parseSpeedDraft('0.4', 'imperial')).toBeNull();
  });
});
