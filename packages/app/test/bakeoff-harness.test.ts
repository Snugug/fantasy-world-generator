import { describe, expect, it, vi } from 'vitest';
import { ARCHITECTURAL_LABEL_EXTRA_CHARS } from '@fantasy-maps/core';
import { CLEAN_ATLAS_STYLE, FANTASY_PARCHMENT_STYLE } from '@fantasy-maps/renderer';
import {
  buildBakeoffGlyphAtlas,
  DEFAULT_ASCII_CHARSET,
  packBakeoffGlyphMetrics,
} from '../src/bakeoff/atlas.js';
import {
  BAKEOFF_THEMES,
  BAKEOFF_WORLDS,
  buildOverviewCameraForWorld,
  buildPanZoomTrajectory,
  findLargestRailCapital,
} from '../src/bakeoff/camera-script.js';
import { computePixelDiff, flipRgbaTopDown, percentile } from '../src/bakeoff/pixel-diff.js';
import { buildSliceStyle, filterStyleToSlice } from '../src/bakeoff/baseline-engine.js';
import { BAKEOFF_IDB_DATABASES } from '../src/bakeoff/baseline-helpers.js';
import {
  getCandidateFactory,
  listRegisteredCandidates,
  registerCandidateFactory,
  runScenario,
} from '../src/bakeoff/runner.js';
import {
  bakeoffRayonThreads,
  checkCapitalDivergence,
  computeBakeoffThreadBudget,
  summarizePhaseSamples,
  summarizeTiles,
} from '../src/bakeoff/telemetry.js';
import {
  ALL_CANDIDATE_IDS,
  CANDIDATE_LABELS,
  SLICE_LAYER_IDS,
  type BakeoffEngine,
  type BakeoffScenarioResult,
} from '../src/bakeoff/types.js';

function stubMinimalDomForRunner(): HTMLElement {
  const fakeCanvas = {
    width: 0,
    height: 0,
    style: { width: '', height: '', display: '' },
    getContext: () => ({ putImageData: () => {} }),
    toDataURL: () => 'data:image/png;base64,AA==',
  };
  vi.stubGlobal('document', { createElement: () => fakeCanvas });
  vi.stubGlobal(
    'ImageData',
    class {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    },
  );
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(performance.now());
    return 1;
  });
  return { replaceChildren: () => {}, appendChild: () => {} } as unknown as HTMLElement;
}

function createRecordingEngineFactory(events: string[], waitGpuArgs: boolean[]): () => BakeoffEngine {
  let instanceSeq = 0;
  return () => {
    const inst = ++instanceSeq;
    let stepIdx = 0;
    return {
      id: 'd',
      async init() {
        events.push(`init:${inst}`);
        return { bootMs: 12.5, worldGenMs: 42, capital: { lon: 10, lat: 20 } };
      },
      async setStyle() {},
      async setCamera() {},
      async waitForSettled() {
        events.push(`settle:${inst}`);
        return { settleMs: 999, frameCount: 2 };
      },
      async stepFrame(_cam, waitGpuDone = false) {
        waitGpuArgs.push(waitGpuDone);
        stepIdx++;
        return {
          cpuMs: stepIdx % 2 === 0 ? 18 : 5,
          gpuDoneMs: stepIdx % 3 === 0 ? 20 : 8,
          gpuTimestampMs: 2.5,
        };
      },
      async captureRgba() {
        events.push(`capture:${inst}`);
        return { width: 1, height: 1, rgba: new Uint8Array([1, 2, 3, 255]) };
      },
      async getStats() {
        return {
          pendingTiles: 0, cachedTiles: 4, drawCalls: 12,
          wasmMemoryBytes: 1024, trackedGpuBytes: 2048, tileSamples: [],
        };
      },
      async dispose() {
        events.push(`dispose:${inst}`);
      },
    };
  };
}

describe('bakeoff harness helpers', () => {
  it('defines the canonical worlds, themes, 5 candidates, and 23 representative slice layers', () => {
    expect(BAKEOFF_WORLDS.map((w) => [w.id, w.seed, w.templateId, w.targetCellCount])).toEqual([
      ['continents-2026', 2026, 'continents', 32_000],
      ['mediterranean-424242', 424242, 'mediterranean', 32_000],
    ]);
    expect(BAKEOFF_THEMES).toEqual(['clean-atlas', 'fantasy-parchment']);
    expect(ALL_CANDIDATE_IDS).toEqual(['baseline', 'a', 'b', 'c', 'd']);
    expect(CANDIDATE_LABELS.baseline).toBe('Baseline (TS WebGL2 + Pool)');
    expect(CANDIDATE_LABELS.a).toBe('A: Rust + WebGPU (GPU-First)');
    expect(CANDIDATE_LABELS.b).toBe('B: Rust + WebGPU (WASM Tiles)');
    expect(CANDIDATE_LABELS.c).toBe('C: Rust + WebGL2 (WASM Tiles)');
    expect(CANDIDATE_LABELS.d).toBe('D: Rust + WebGL2 (GPU-First)');
    expect(SLICE_LAYER_IDS).toHaveLength(23);
    expect(new Set(SLICE_LAYER_IDS).size).toBe(23);
    expect(SLICE_LAYER_IDS).toContain('terrain');
    expect(SLICE_LAYER_IDS).toContain('city-rail-tracks');
    expect(SLICE_LAYER_IDS).toContain('city-micro-labels');
    expect(BAKEOFF_IDB_DATABASES).toEqual([
      'fantasy-maps-tile-cache',
      'fantasy-maps-glyph-atlas-cache',
      'fantasy-maps-world-cache',
    ]);
  });

  it('caps bakeoffRayonThreads() to [1, 8] leaving 1 core free and bounds Baseline pool budget', () => {
    expect(bakeoffRayonThreads()).toBeGreaterThanOrEqual(1);
    expect(bakeoffRayonThreads()).toBeLessThanOrEqual(8);
    expect(bakeoffRayonThreads(undefined)).toBe(3);
    expect(bakeoffRayonThreads(0)).toBe(3);
    expect(bakeoffRayonThreads(1)).toBe(1);
    expect(bakeoffRayonThreads(2)).toBe(1);
    expect(bakeoffRayonThreads(4)).toBe(3);
    expect(bakeoffRayonThreads(8)).toBe(7);
    expect(bakeoffRayonThreads(9)).toBe(8);
    expect(bakeoffRayonThreads(16)).toBe(8);
    expect(bakeoffRayonThreads(32)).toBe(8);

    for (const cores of [2, 4, 8, 12, 16, 24, 32]) {
      const b = computeBakeoffThreadBudget(cores);
      expect(b.bakeoffRayonThreads).toBe(bakeoffRayonThreads(cores));
      expect(b.baselineEffectiveTileWorkers).toBeGreaterThanOrEqual(1);
      expect(b.baselineEffectiveTileWorkers * b.baselineTileThreadsEach).toBeLessThanOrEqual(
        Math.max(b.bakeoffRayonThreads, b.baselineTileThreadsEach),
      );
    }
  });

  it('builds the unified bakeoff glyph atlas with ASCII + architectural extra chars and packs metrics cleanly', () => {
    const atlas = buildBakeoffGlyphAtlas('ΩЖ');
    for (const ch of DEFAULT_ASCII_CHARSET) {
      expect(atlas.glyphs[ch]).toBeDefined();
    }
    for (const ch of ARCHITECTURAL_LABEL_EXTRA_CHARS) {
      expect(atlas.glyphs[ch]).toBeDefined();
    }
    expect(atlas.glyphs['Ω']).toBeDefined();
    expect(atlas.glyphs['Ж']).toBeDefined();

    const packed = packBakeoffGlyphMetrics(atlas);
    const glyphKeys = Object.keys(atlas.glyphs);
    expect(packed).toBeInstanceOf(Float32Array);
    expect(packed.length).toBe(2 + glyphKeys.length * 10);
    expect(packed[0]).toBe(atlas.baseFontSize);
    expect(packed[1]).toBe(atlas.buffer);
    const firstKey = glyphKeys[0]!;
    expect(packed[2]).toBe(firstKey.codePointAt(0));
    expect(packed[3]).toBeCloseTo(atlas.glyphs[firstKey]!.u0, 5);
    expect(packed[11]).toBeCloseTo(atlas.glyphs[firstKey]!.glyphAdvance, 5);
  });

  it('summarizes tile latency buckets across queueWait, compile, cpuPrep, gpuCompute, upload', () => {
    const summary = summarizeTiles([
      { z: 5, x: 0, y: 0, totalMs: 10, queueWaitMs: 1, compileMs: 6, cpuPrepMs: 2, gpuComputeMs: 4, uploadMs: 3 },
      { z: 5, x: 1, y: 0, totalMs: 20, queueWaitMs: 3, compileMs: 12, cpuPrepMs: 5, gpuComputeMs: 7, uploadMs: 5 },
      { z: 5, x: 2, y: 0, totalMs: 30, queueWaitMs: 5, compileMs: 18, cpuPrepMs: 8, gpuComputeMs: 10, uploadMs: 7 },
    ]);
    expect(summary.tileCount).toBe(3);
    expect(summary.totalP50Ms).toBe(20);
    expect(summary.totalP95Ms).toBe(30);
    expect(summary.queueWaitP50Ms).toBe(3);
    expect(summary.queueWaitP95Ms).toBe(5);
    expect(summary.compileP50Ms).toBe(12);
    expect(summary.compileP95Ms).toBe(18);
    expect(summary.cpuPrepP50Ms).toBe(5);
    expect(summary.cpuPrepP95Ms).toBe(8);
    expect(summary.gpuComputeP50Ms).toBe(7);
    expect(summary.gpuComputeP95Ms).toBe(10);
    expect(summary.uploadP50Ms).toBe(5);
    expect(summary.uploadP95Ms).toBe(7);
  });

  it('computes over16msCpu/Gpu/WallCount, wallP50/95, and gpuTimestampP50/95 accurately', () => {
    const phase = summarizePhaseSamples(
      [4, 8, 17, 22],
      [6, 18, 20, 25],
      [1.2, 2.4, 3.6],
      [10, 19, 21, 30],
    );
    expect(phase.frames).toBe(4);
    expect(phase.over16msCpuCount).toBe(2);
    expect(phase.over16msCount).toBe(2);
    expect(phase.over16msGpuCount).toBe(3);
    expect(phase.over16msWallCount).toBe(3);
    expect(phase.wallP50Ms).toBe(19);
    expect(phase.wallP95Ms).toBe(30);
    expect(phase.wallP99Ms).toBe(30);
    expect(phase.gpuTimestampP50Ms).toBeCloseTo(2.4, 5);
    expect(phase.gpuTimestampP95Ms).toBeCloseTo(3.6, 5);

    const noTs = summarizePhaseSamples([5], [6], [], [7]);
    expect(noTs.gpuTimestampP50Ms).toBeNull();
    expect(noTs.gpuTimestampP95Ms).toBeNull();
  });

  it('isolates snapshot captureRgba() completely outside timed iterations and defaults waitGpuDone=true', async () => {
    const events: string[] = [];
    const waitGpuArgs: boolean[] = [];
    const fakeContainer = stubMinimalDomForRunner();
    try {
      registerCandidateFactory('d', createRecordingEngineFactory(events, waitGpuArgs));
      const res = await runScenario({
        candidateId: 'd',
        world: BAKEOFF_WORLDS[0]!,
        styleId: 'clean-atlas',
        container: fakeContainer,
        runs: 2,
        captureSnapshots: true,
      });

      expect(res.runs).toHaveLength(2);
      expect(res.runs[0]!.bootMs).toBe(12.5);
      // Main-thread timing around waitForSettled() overrides engine's synthetic 999ms value.
      expect(res.runs[0]!.overviewFirstPaintMs).toBeLessThan(500);
      expect(res.runs[0]!.citySettleMs).toBeLessThan(500);
      expect(res.runs[0]!.phases.overviewPan.over16msCpuCount).toBe(30);
      expect(res.runs[0]!.phases.overviewPan.over16msGpuCount).toBe(20);
      expect(res.runs[0]!.phases.overviewPan.gpuTimestampP50Ms).toBeCloseTo(2.5, 5);
      expect(res.runs[0]!.phases.overviewPan.wallP50Ms).toBeGreaterThanOrEqual(0);
      expect(waitGpuArgs.length).toBe(360);
      expect(waitGpuArgs.every((v) => v === true)).toBe(true);

      // Timed runs are instances 1 and 2; captureRgba() MUST ONLY run on post-timing instance 3!
      expect(events.filter((e) => e.startsWith('capture:'))).toEqual(['capture:3', 'capture:3']);
      expect(events.indexOf('dispose:1')).toBeLessThan(events.indexOf('capture:3'));
      expect(events.indexOf('dispose:2')).toBeLessThan(events.indexOf('capture:3'));
      expect(res.captures.overview?.view).toBe('overview');
      expect(res.captures.city?.view).toBe('city');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('detects capital coordinate divergence > 1e-3 deg across candidates', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const makeScenario = (
        candidateId: 'baseline' | 'a' | 'd',
        capital: { lon: number; lat: number },
      ): BakeoffScenarioResult =>
        ({
          candidateId,
          world: BAKEOFF_WORLDS[0]!,
          styleId: 'clean-atlas',
          runs: [{ capital }],
        }) as unknown as BakeoffScenarioResult;

      const clean = checkCapitalDivergence([
        makeScenario('baseline', { lon: 10.0, lat: 20.0 }),
        makeScenario('a', { lon: 10.0004, lat: 19.9996 }),
      ]);
      expect(clean).toEqual([]);

      const divergent = checkCapitalDivergence([
        makeScenario('baseline', { lon: 10.0, lat: 20.0 }),
        makeScenario('d', { lon: 10.05, lat: 20.0 }),
      ]);
      expect(divergent).toHaveLength(1);
      expect(divergent[0]!.candidateId).toBe('d');
      expect(divergent[0]!.maxDeltaDeg).toBeCloseTo(0.05, 5);
      expect(warnSpy).toHaveBeenCalledOnce();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('builds a deterministic 180-frame 3-phase pan/zoom trajectory', () => {
    const overview = { centerLon: 0, centerLat: 20, zoom: 5 };
    const capital = { lon: 12.5, lat: 24.2 };
    const traj = buildPanZoomTrajectory(overview, capital);
    expect(traj).toEqual(buildPanZoomTrajectory(overview, capital));
    expect(traj.overviewPan).toHaveLength(60);
    expect(traj.zoomIn).toHaveLength(60);
    expect(traj.cityPan).toHaveLength(60);
    expect(traj.overviewPan[0]!.zoom).toBeCloseTo(5.0, 5);
    expect(traj.zoomIn[59]!.zoom).toBeCloseTo(14.5, 2);
    expect(traj.zoomIn[59]!.centerLon).toBeCloseTo(capital.lon, 4);
    expect(traj.cityPan[0]!.centerLat).toBeCloseTo(capital.lat, 4);
    const cam = buildOverviewCameraForWorld(BAKEOFF_WORLDS[0]!);
    expect(cam.zoom).toBe(5.0);
  });

  it('selects the largest rail-connected capital with clean fallbacks', () => {
    const picked = findLargestRailCapital([
      { id: 1, lon: 1, lat: 2, population: 500_000, administrativeTier: 'capital', institutions: [] },
      { id: 2, lon: 3, lat: 4, population: 400_000, administrativeTier: 'municipal', institutions: [{ kind: 'rail-station' }] },
      { id: 3, lon: 5, lat: 6, population: 250_000, administrativeTier: 'capital', institutions: [{ kind: 'rail-station' }] },
      { id: 4, lon: 7, lat: 8, population: 300_000, administrativeTier: 'capital', institutions: [{ kind: 'rail-station' }] },
    ]);
    expect(picked).toEqual({ lon: 7, lat: 8 });
    expect(findLargestRailCapital([])).toEqual({ lon: 0, lat: 0 });
  });

  it('computes exact pixel diff statistics, flip, percentiles, slice styles, and candidate registration', () => {
    const a = new Uint8Array([10, 20, 30, 255, 100, 100, 100, 255]);
    const b = new Uint8Array([10, 21, 30, 255, 110, 100, 100, 255]);
    const diff = computePixelDiff(a, b, 2, 1);
    expect(diff.diffGt0Count).toBe(2);
    expect(diff.diffGt2Count).toBe(1);
    expect(diff.maxChannelDelta).toBe(10);
    expect(Array.from(flipRgbaTopDown(a, 1, 2))).toEqual([100, 100, 100, 255, 10, 20, 30, 255]);
    expect(percentile([40, 10, 30, 20], 50)).toBe(20);
    expect(percentile([], 50)).toBe(0);

    const clean = buildSliceStyle('clean-atlas');
    const parch = buildSliceStyle('fantasy-parchment');
    expect(clean.layers.map((l) => l.id)).toEqual(filterStyleToSlice(CLEAN_ATLAS_STYLE).layers.map((l) => l.id));
    expect(clean.layers).toHaveLength(SLICE_LAYER_IDS.length);
    expect(parch.layers).toHaveLength(SLICE_LAYER_IDS.length);
    expect(FANTASY_PARCHMENT_STYLE.layers.length).toBeGreaterThan(SLICE_LAYER_IDS.length);

    const fakeFactory = () => ({ id: 'a' }) as unknown as BakeoffEngine;
    registerCandidateFactory('a', fakeFactory);
    expect(getCandidateFactory('a')).toBe(fakeFactory);
    expect(listRegisteredCandidates()).toContain('a');
  });
});
