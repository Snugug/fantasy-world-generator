import { describe, expect, it } from 'vitest';
import { CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE } from '@fantasy-maps/renderer';
import {
  BAKEOFF_THEMES,
  BAKEOFF_WORLDS,
  buildOverviewCameraForWorld,
  buildPanZoomTrajectory,
  findLargestRailCapital,
} from '../src/bakeoff/camera-script.js';
import { computePixelDiff, flipRgbaTopDown, percentile } from '../src/bakeoff/pixel-diff.js';
import { buildSliceStyle, filterStyleToSlice } from '../src/bakeoff/baseline-engine.js';
import {
  getCandidateFactory,
  listRegisteredCandidates,
  registerCandidateFactory,
} from '../src/bakeoff/runner.js';
import { SLICE_LAYER_IDS, type BakeoffEngine } from '../src/bakeoff/types.js';

describe('bakeoff harness helpers', () => {
  it('defines the canonical worlds, themes, and 23 representative slice layers', () => {
    expect(BAKEOFF_WORLDS.map((w) => [w.id, w.seed, w.templateId, w.targetCellCount])).toEqual([
      ['continents-2026', 2026, 'continents', 32_000],
      ['mediterranean-424242', 424242, 'mediterranean', 32_000],
    ]);
    expect(BAKEOFF_THEMES).toEqual(['clean-atlas', 'fantasy-parchment']);
    expect(SLICE_LAYER_IDS).toHaveLength(23);
    expect(new Set(SLICE_LAYER_IDS).size).toBe(23);
    expect(SLICE_LAYER_IDS).toContain('terrain');
    expect(SLICE_LAYER_IDS).toContain('city-rail-tracks');
    expect(SLICE_LAYER_IDS).toContain('city-micro-labels');
  });

  it('builds a deterministic 180-frame 3-phase pan/zoom trajectory', () => {
    const overview = { centerLon: 0, centerLat: 20, zoom: 5 };
    const capital = { lon: 12.5, lat: 24.2 };
    const traj = buildPanZoomTrajectory(overview, capital);
    const traj2 = buildPanZoomTrajectory(overview, capital);

    expect(traj).toEqual(traj2);
    expect(traj.overviewPan).toHaveLength(60);
    expect(traj.zoomIn).toHaveLength(60);
    expect(traj.cityPan).toHaveLength(60);

    expect(traj.overviewPan[0]!.zoom).toBeCloseTo(5.0, 5);
    expect(traj.overviewPan[59]!.zoom).toBeCloseTo(5.0, 5);
    const lons = traj.overviewPan.map((c) => c.centerLon);
    expect(Math.max(...lons) - Math.min(...lons)).toBeGreaterThan(20);

    expect(traj.zoomIn[0]!.zoom).toBeCloseTo(5.0, 2);
    expect(traj.zoomIn[59]!.zoom).toBeCloseTo(14.5, 2);
    for (let i = 1; i < traj.zoomIn.length; i++) {
      expect(traj.zoomIn[i]!.zoom).toBeGreaterThanOrEqual(traj.zoomIn[i - 1]!.zoom);
    }
    expect(traj.zoomIn[59]!.centerLon).toBeCloseTo(capital.lon, 4);
    expect(traj.zoomIn[59]!.centerLat).toBeCloseTo(capital.lat, 4);

    expect(traj.cityPan[0]!.zoom).toBeCloseTo(14.5, 2);
    expect(traj.cityPan[0]!.centerLon).toBeCloseTo(capital.lon, 4);
    expect(traj.cityPan[0]!.centerLat).toBeCloseTo(capital.lat, 4);
    expect(traj.cityPan[59]!.zoom).toBeCloseTo(14.5, 2);

    for (const cam of [...traj.overviewPan, ...traj.zoomIn, ...traj.cityPan]) {
      expect(Number.isFinite(cam.centerLon)).toBe(true);
      expect(Number.isFinite(cam.centerLat)).toBe(true);
      expect(cam.centerLon).toBeGreaterThanOrEqual(-180);
      expect(cam.centerLon).toBeLessThanOrEqual(180);
      expect(cam.centerLat).toBeGreaterThanOrEqual(-85.051129);
      expect(cam.centerLat).toBeLessThanOrEqual(85.051129);
    }
  });

  it('builds deterministic overview cameras for bakeoff worlds', () => {
    const cam = buildOverviewCameraForWorld(BAKEOFF_WORLDS[0]!);
    expect(cam.zoom).toBe(5.0);
    expect(Number.isFinite(cam.centerLon)).toBe(true);
    expect(Number.isFinite(cam.centerLat)).toBe(true);
  });

  it('selects the largest rail-connected capital with clean fallbacks', () => {
    const picked = findLargestRailCapital([
      { id: 1, lon: 1, lat: 2, population: 500_000, administrativeTier: 'capital', institutions: [] },
      {
        id: 2,
        lon: 3,
        lat: 4,
        population: 400_000,
        administrativeTier: 'municipal',
        institutions: [{ kind: 'rail-station' }],
      },
      {
        id: 3,
        lon: 5,
        lat: 6,
        population: 250_000,
        administrativeTier: 'capital',
        institutions: [{ kind: 'rail-station' }],
      },
      {
        id: 4,
        lon: 7,
        lat: 8,
        population: 300_000,
        administrativeTier: 'capital',
        institutions: [{ kind: 'rail-station' }],
      },
    ]);
    expect(picked).toEqual({ lon: 7, lat: 8 });

    const fallbackCap = findLargestRailCapital([
      { id: 1, lon: 10, lat: 11, population: 50_000, administrativeTier: 'capital', institutions: [] },
      { id: 2, lon: 12, lat: 13, population: 90_000, administrativeTier: 'municipal', institutions: [] },
    ]);
    expect(fallbackCap).toEqual({ lon: 10, lat: 11 });

    const fallbackAny = findLargestRailCapital([
      { id: 1, lon: -4, lat: 15, population: 20_000, administrativeTier: 'none', institutions: [] },
    ]);
    expect(fallbackAny).toEqual({ lon: -4, lat: 15 });

    expect(findLargestRailCapital([])).toEqual({ lon: 0, lat: 0 });
  });

  it('computes exact pixel diff statistics and 10x amplified heatmap', () => {
    const a = new Uint8Array([10, 20, 30, 255, 100, 100, 100, 255]);
    const b = new Uint8Array([10, 21, 30, 255, 110, 100, 100, 255]);
    const diff = computePixelDiff(a, b, 2, 1);

    expect(diff.totalPixels).toBe(2);
    expect(diff.diffGt0Count).toBe(2);
    expect(diff.diffGt2Count).toBe(1);
    expect(diff.diffGt0Pct).toBeCloseTo(100, 5);
    expect(diff.diffGt2Pct).toBeCloseTo(50, 5);
    expect(diff.maxChannelDelta).toBe(10);
    expect(diff.meanAbsDelta).toBeCloseTo(11 / 8, 5);
    expect(Array.from(diff.diffRgba)).toEqual([0, 10, 0, 255, 100, 0, 0, 255]);

    const identical = computePixelDiff(a, a, 2, 1);
    expect(identical.diffGt0Count).toBe(0);
    expect(identical.diffGt2Count).toBe(0);
    expect(identical.maxChannelDelta).toBe(0);

    expect(() => computePixelDiff(new Uint8Array(4), b, 2, 1)).toThrow();

    const bottomUp = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
    expect(Array.from(flipRgbaTopDown(bottomUp, 1, 2))).toEqual([4, 5, 6, 255, 1, 2, 3, 255]);
  });

  it('computes p50/p95/p99 percentiles accurately', () => {
    const vals = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(vals, 50)).toBe(50);
    expect(percentile(vals, 95)).toBe(95);
    expect(percentile(vals, 99)).toBe(99);
    expect(percentile([40, 10, 30, 20], 50)).toBe(20);
    expect(percentile([], 50)).toBe(0);
  });

  it('filters Clean Atlas and Fantasy Parchment styles to the exact 23 slice layers', () => {
    const cleanOrigCount = CLEAN_ATLAS_STYLE.layers.length;
    const parchOrigCount = FANTASY_PARCHMENT_STYLE.layers.length;

    const clean = buildSliceStyle('clean-atlas');
    const parch = buildSliceStyle('fantasy-parchment');
    const direct = filterStyleToSlice(CLEAN_ATLAS_STYLE);

    expect(CLEAN_ATLAS_STYLE.layers.length).toBe(cleanOrigCount);
    expect(FANTASY_PARCHMENT_STYLE.layers.length).toBe(parchOrigCount);

    expect(clean.layers.map((l) => l.id)).toEqual(direct.layers.map((l) => l.id));
    expect(clean.layers).toHaveLength(SLICE_LAYER_IDS.length);
    expect(parch.layers).toHaveLength(SLICE_LAYER_IDS.length);

    const sliceSet = new Set<string>(SLICE_LAYER_IDS);
    for (const style of [clean, parch]) {
      for (const layer of style.layers) {
        expect(sliceSet.has(layer.id)).toBe(true);
        expect(layer.visible).toBe(true);
      }
      const ids = style.layers.map((l) => l.id);
      expect(ids).not.toContain('waterfalls');
      expect(ids).not.toContain('waterfall-labels');
      expect(ids).not.toContain('natural-landmarks');
      expect(ids).not.toContain('volcanoes');
      expect(ids).not.toContain('city-details');
      expect(ids).not.toContain('city-rail-details');
      expect(ids).not.toContain('religions');
    }

    expect(clean.postProcess?.map((p) => p.id)).toEqual(['coastal-shelf']);
    expect(parch.postProcess?.map((p) => p.id)).toEqual(['parchment-grain-and-vignette']);
  });

  it('registers and lists candidate engine factories cleanly', () => {
    const fakeFactory = () => ({ id: 'a' }) as unknown as BakeoffEngine;
    registerCandidateFactory('a', fakeFactory);
    expect(getCandidateFactory('a')).toBe(fakeFactory);
    expect(listRegisteredCandidates()).toContain('a');
  });
});
