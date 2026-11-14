import { describe, expect, it } from 'vitest';
import {
  CANONICAL_LANDMASS_TEMPLATES,
  MAP_ASPECT_IDS,
  MAP_ASPECT_PRESETS,
  computeBoundsForAspect,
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
  CARTOGRAPHIC_OVERLAYS,
  computeScaleBar,
  isOverlayChecked,
  LANDMASS_TEMPLATE_OPTIONS,
  pickCanvasInspectableSettlement,
  pickNextWorldSeed,
  projectLonLatToScreen,
  styleUsesTimeUniform,
} from '../src/lib/studioHelpers.js';

function getHypsometricFixture(): MapStyleSpec {
  const fromBuiltIn = BUILT_IN_STYLES.find((s) => s.id === 'hypsometric-relief');
  if (fromBuiltIn) {
    return structuredClone(fromBuiltIn);
  }
  return {
    id: 'hypsometric-relief',
    name: 'Hypsometric Relief',
    backgroundColor: [0.22, 0.39, 0.62, 1.0],
    layers: [
      { id: 'map-ocean', source: 'map-bounds', primitive: 'polygon', visible: true },
      { id: 'landmass', source: 'landmass', primitive: 'polygon', visible: true },
      { id: 'terrain', source: 'terrain', primitive: 'terrain-field', visible: true },
      { id: 'lakes', source: 'lakes', primitive: 'polygon', visible: true },
      { id: 'rivers', source: 'rivers', primitive: 'line', visible: true },
      { id: 'coastlines', source: 'coastlines', primitive: 'line', visible: true },
      { id: 'settlements', source: 'settlements', primitive: 'polygon', visible: true },
      { id: 'labels', source: 'labels', primitive: 'symbol', visible: true },
      { id: 'map-frame', source: 'map-frame', primitive: 'line', visible: true },
    ],
  };
}

describe('Scale bar calculation (ScaleHud)', () => {
  it('computes snapped 1-2-5 cartographic scale from centerLat and zoom only', () => {
    const atCenter = computeScaleBar(41.0, 4.2);
    expect(atCenter.label).toMatch(/^\d+ (m|km)$/);
    expect(atCenter.barWidthPx).toBeGreaterThanOrEqual(60);
    expect(atCenter.barWidthPx).toBeLessThanOrEqual(160);
    expect(atCenter.barWidthPx).toBe(Math.round(atCenter.snappedMeters / atCenter.metersPerPx));

    const zoomedIn = computeScaleBar(41.0, 8.5);
    expect(zoomedIn.snappedMeters).toBeLessThan(atCenter.snappedMeters);
    expect(zoomedIn.label).toMatch(/^\d+ (m|km)$/);
  });

  it('uses clean 1-2-5 * 10^n distances across wide zoom range', () => {
    const validSteps = new Set([
      5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000,
      500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
    ]);
    for (let z = 2.5; z <= 12; z += 0.35) {
      const res = computeScaleBar(41.0, z);
      expect(validSteps.has(res.snappedMeters)).toBe(true);
    }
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

describe('Canonical landmass templates & map aspect presets', () => {
  it('exposes all 14 canonical Azgaar landmass templates with cartographic labels', () => {
    expect(LANDMASS_TEMPLATE_OPTIONS.map((o) => o.id)).toEqual([...CANONICAL_LANDMASS_TEMPLATES]);
    expect(LANDMASS_TEMPLATE_OPTIONS.map((o) => o.label)).toEqual([
      'Continents',
      'Old World',
      'Pangea',
      'Archipelago',
      'Shattered',
      'Fractious',
      'Mediterranean',
      'Peninsula',
      'Isthmus',
      'High Island',
      'Low Island',
      'Volcano',
      'Atoll',
      'Taklamakan',
    ]);
  });

  it('computes distinct geographic bounds for 16:9, A4, 4:3, and Letter aspect presets', () => {
    expect(MAP_ASPECT_PRESETS.map((p) => p.id)).toEqual([...MAP_ASPECT_IDS]);
    const b16x9 = computeBoundsForAspect('16:9');
    const bA4 = computeBoundsForAspect('a4-landscape');
    const b4x3 = computeBoundsForAspect('4:3');
    const bPortrait = computeBoundsForAspect('a4-portrait');

    expect(b16x9.maxLon - b16x9.minLon).toBeGreaterThan(bA4.maxLon - bA4.minLon);
    expect(bA4.maxLon - bA4.minLon).toBeGreaterThan(b4x3.maxLon - b4x3.minLon);
    expect(bPortrait.maxLat - bPortrait.minLat).toBeGreaterThan(b16x9.maxLat - b16x9.minLat);
  });
});

describe('Cartographic overlays', () => {
  it('exposes only meaningful cartographic overlays and never structural layers', () => {
    const ids = CARTOGRAPHIC_OVERLAYS.map((o) => o.id);
    expect(ids).toEqual([
      'polities',
      'borders',
      'biomes',
      'terrain',
      'rivers',
      'routes',
      'labels',
    ]);

    const exposedLayerIds = new Set(CARTOGRAPHIC_OVERLAYS.flatMap((o) => o.layerIds));
    for (const structural of ['map-ocean', 'ocean', 'landmass', 'lakes', 'coastlines', 'map-frame']) {
      expect(exposedLayerIds.has(structural)).toBe(false);
    }
  });

  it('toggles both settlements and labels together for Settlements & Labels', () => {
    const style = structuredClone(CLEAN_ATLAS_STYLE);
    expect(isOverlayChecked(style, 'labels')).toBe(true);

    const changed = applyOverlayVisibility(style, 'labels', false);
    expect(changed).toEqual(['settlements', 'labels']);
    expect(style.layers.find((l) => l.id === 'settlements')?.visible).toBe(false);
    expect(style.layers.find((l) => l.id === 'labels')?.visible).toBe(false);
    expect(isOverlayChecked(style, 'labels')).toBe(false);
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
});

describe('GLSL Shader Studio removal & time uniform check', () => {
  it('removes custom shader studio presets and mutators while retaining styleUsesTimeUniform', () => {
    expect('SHADER_PRESETS' in studioHelpers).toBe(false);
    expect('ELEVATION_CONTOURS_GLSL' in studioHelpers).toBe(false);
    expect('ANIMATED_SEA_SHIMMER_GLSL' in studioHelpers).toBe(false);
    expect('ENGRAVED_COPPERPLATE_GLSL' in studioHelpers).toBe(false);
    expect('applyCustomShaderToStyle' in studioHelpers).toBe(false);
    expect('resetShaderTargetInStyle' in studioHelpers).toBe(false);
    expect('resolvePostProcessTargetId' in studioHelpers).toBe(false);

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
});

describe('Canvas settlement projection helpers', () => {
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
});
