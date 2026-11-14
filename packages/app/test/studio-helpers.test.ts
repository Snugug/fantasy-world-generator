import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_STYLES,
  CLEAN_ATLAS_STYLE,
  FMG_HEIGHTMAP_STYLE,
  getLayerShaderSource,
} from '@fantasy-maps/renderer';
import {
  applyCustomShaderToStyle,
  applyOverlayVisibility,
  CARTOGRAPHIC_OVERLAYS,
  computeScaleBar,
  isOverlayChecked,
  pickNextWorldSeed,
  resetShaderTargetInStyle,
  resolvePostProcessTargetId,
  SHADER_PRESETS,
  styleUsesTimeUniform,
} from '../src/lib/studioHelpers.js';

describe('Scale bar calculation (ScaleHud)', () => {
  it('computes snapped 1-2-5 cartographic scale from centerLat and zoom only', () => {
    const atCenter = computeScaleBar(46.0, 4.2);
    expect(atCenter.label).toMatch(/^\d+ (m|km)$/);
    expect(atCenter.barWidthPx).toBeGreaterThanOrEqual(60);
    expect(atCenter.barWidthPx).toBeLessThanOrEqual(160);
    expect(atCenter.barWidthPx).toBe(Math.round(atCenter.snappedMeters / atCenter.metersPerPx));

    // Zooming in decreases snapped distance
    const zoomedIn = computeScaleBar(46.0, 8.5);
    expect(zoomedIn.snappedMeters).toBeLessThan(atCenter.snappedMeters);
    expect(zoomedIn.label).toMatch(/^\d+ (m|km)$/);
  });

  it('uses clean 1-2-5 * 10^n distances across wide zoom range', () => {
    const validSteps = new Set([
      5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000, 200_000,
      500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
    ]);
    for (let z = 2.5; z <= 12; z += 0.35) {
      const res = computeScaleBar(46.0, z);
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

    // Even if RNG collides with currentSeed, pickNextWorldSeed steps away deterministically
    const colliding = 100_000;
    const avoided = pickNextWorldSeed(colliding, () => 0.0);
    expect(avoided).not.toBe(colliding);
    expect(avoided).toBeGreaterThanOrEqual(100_000);
  });
});

describe('Cartographic overlays', () => {
  it('exposes only meaningful cartographic overlays and never raw landmass/ocean/lakes/coastlines', () => {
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

  it('keeps landmass visible with emerald base fill when toggling Relief Shading on fmg-heightmap', () => {
    const style = structuredClone(FMG_HEIGHTMAP_STYLE);
    applyOverlayVisibility(style, 'terrain', false);
    expect(style.layers.find((l) => l.id === 'terrain')?.visible).toBe(false);
    expect(style.layers.find((l) => l.id === 'landmass')?.visible).toBe(true);
    expect(style.layers.find((l) => l.id === 'ocean')?.visible).toBe(true);
  });
});

describe('Live GLSL Shader Studio helpers & presets', () => {
  it('updates layer or post-process shader and resets cleanly back to built-in style defaults', () => {
    for (const preset of BUILT_IN_STYLES) {
      const style = structuredClone(preset);
      expect(styleUsesTimeUniform(style)).toBe(false);

      // Apply contours preset to terrain
      const withContours = applyCustomShaderToStyle(
        style,
        'terrain',
        SHADER_PRESETS.contours.fragmentShader,
      );
      expect(getLayerShaderSource(withContours, 'terrain')?.fragment).toBe(
        SHADER_PRESETS.contours.fragmentShader,
      );

      // Reset terrain back to default
      const restored = resetShaderTargetInStyle(withContours, 'terrain');
      expect(getLayerShaderSource(restored, 'terrain')?.fragment).toBe(
        getLayerShaderSource(preset, 'terrain')?.fragment,
      );

      // Apply animated sea shimmer to post-process pass and detect u_time animation requirement
      const postId = resolvePostProcessTargetId(style);
      const withShimmer = applyCustomShaderToStyle(
        style,
        postId,
        SHADER_PRESETS.shimmer.fragmentShader,
      );
      expect(styleUsesTimeUniform(withShimmer)).toBe(true);

      const restoredPost = resetShaderTargetInStyle(withShimmer, postId);
      expect(styleUsesTimeUniform(restoredPost)).toBe(false);
    }
  });
});
