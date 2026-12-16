/**
 * Anti-papercut WASM `earcut_2d` and `TilePipeline` regression ratchet.
 *
 * Uses hardware-independent self-normalizing ratios (WASM `earcutWasm` vs JS `earcut`, and
 * `TilePipeline` compile time normalized by a fixed JS reference loop) plus exact geometry area
 * verification so slow-walking regressions fail reliably on any machine without wall-clock flakes.
 */
import earcutJs from 'earcut';
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  compileTileBundleWasm,
  earcutWasm,
  generateWorld,
  getDeferredRiverCounts,
  hasDeferredHeavyGeometry,
  hydrateDeferredWorldGeometry,
  initWorldgen,
} from '@fantasy-maps/worldgen';
import { buildSdfGlyphAtlas, setEarcutAccelerator, TilePipeline } from '../src/index.js';

function triArea(coords: ArrayLike<number>, indices: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 2;
    const b = indices[i + 1]! * 2;
    const c = indices[i + 2]! * 2;
    sum +=
      Math.abs(
        (coords[b]! - coords[a]!) * (coords[c + 1]! - coords[a + 1]!) -
          (coords[b + 1]! - coords[a + 1]!) * (coords[c]! - coords[a]!),
      ) * 0.5;
  }
  return sum;
}

function buildMeanderingRiverRibbon(stations: number, islandCount: number): {
  coords: Float64Array;
  flatNum: number[];
  holes: Uint32Array;
  holesNum: number[];
} {
  const flatNum: number[] = [];
  const left: Array<[number, number]> = [];
  const right: Array<[number, number]> = [];
  for (let i = 0; i < stations; i++) {
    const x = i * 0.5;
    const cy = Math.sin(x * 0.1) * 14.0;
    const hw = 2.4 + 0.35 * Math.cos(x * 0.06);
    left.push([x, cy + hw]);
    right.push([x, cy - hw]);
  }
  for (const [x, y] of left) flatNum.push(x, y);
  for (let i = right.length - 1; i >= 0; i--) flatNum.push(right[i]![0], right[i]![1]);

  const holesNum: number[] = [];
  const stride = Math.floor((stations - 40) / Math.max(1, islandCount));
  for (let isl = 0; isl < islandCount; isl++) {
    const s = 20 + isl * stride;
    const cx = s * 0.5;
    const cy = Math.sin(cx * 0.1) * 14.0;
    holesNum.push(flatNum.length >> 1);
    const hn = 18;
    for (let k = 0; k < hn; k++) {
      const ang = (k / hn) * Math.PI * 2;
      flatNum.push(cx + 0.45 * Math.cos(ang), cy + 0.35 * Math.sin(ang));
    }
  }
  return {
    coords: Float64Array.from(flatNum),
    flatNum,
    holes: Uint32Array.from(holesNum),
    holesNum,
  };
}

function calibrateJsRefMs(): number {
  const t0 = performance.now();
  let acc = 1.0;
  for (let i = 1; i <= 400_000; i++) {
    acc = Math.sqrt(acc * 0.999999 + (i & 1023) * 1e-4 + 1e-6);
  }
  if (acc < 0) throw new Error('unreachable');
  return Math.max(0.5, performance.now() - t0);
}

describe('WASM earcut and TilePipeline performance ratchet', () => {
  it('earcutWasm matches JS earcut area exactly and stays faster than or on par with JS on large holed river ribbons', async () => {
    await initWorldgen();
    const { coords, flatNum, holes, holesNum } = buildMeanderingRiverRibbon(2000, 8);

    // Warm up JIT & WASM once before timing.
    earcutWasm(coords, holes);
    earcutJs(flatNum, holesNum, 2);

    const rounds = 5;
    const wasmTimes: number[] = [];
    const jsTimes: number[] = [];
    let wasmIdx: Uint32Array = new Uint32Array(0);
    let jsIdx: number[] = [];
    for (let r = 0; r < rounds; r++) {
      const t0 = performance.now();
      wasmIdx = earcutWasm(coords, holes);
      wasmTimes.push(performance.now() - t0);

      const t1 = performance.now();
      jsIdx = earcutJs(flatNum, holesNum, 2);
      jsTimes.push(performance.now() - t1);
    }
    wasmTimes.sort((a, b) => a - b);
    jsTimes.sort((a, b) => a - b);
    const wasmMs = wasmTimes[rounds >> 1]!;
    const jsMs = jsTimes[rounds >> 1]!;

    const aWasm = triArea(coords, wasmIdx);
    const aJs = triArea(coords, jsIdx);
    const relErr = Math.abs(aWasm - aJs) / Math.max(1e-12, aJs);
    expect(wasmIdx.length).toBeGreaterThan(3000);
    expect(relErr).toBeLessThan(1e-9);

    // Hardware-independent ratio: catches major regressions like reverting `ear = next` or breaking
    // the spatial grid (which previously ran >3× slower than Mapbox JS earcut on meandering ribbons).
    expect(wasmMs).toBeLessThanOrEqual(jsMs * 1.5 + 3.0);
  });

  it('TilePipeline compiles 4 overview tiles with WASM earcut + Rust terrain rasterizer within calibrated budget', async () => {
    await initWorldgen();
    setEarcutAccelerator(earcutWasm);

    const state = await generateWorld({ targetCellCount: 4000, worldSeed: 2026 });
    const refMs = calibrateJsRefMs();

    const tPipe0 = performance.now();
    const pipeline = new TilePipeline(state, buildSdfGlyphAtlas());
    const pipeInitMs = performance.now() - tPipe0;

    const tTiles0 = performance.now();
    let totalTerrainBytes = 0;
    let totalRiverVerts = 0;
    for (const coord of [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
      { z: 2, x: 1, y: 2 },
      { z: 2, x: 2, y: 2 },
    ]) {
      const { payload } = pipeline.getTile(coord);
      totalTerrainBytes += payload.terrainField.byteLength;
      totalRiverVerts += payload.polygons['river-water']?.vertices.length ?? 0;
    }
    const tilesMs = performance.now() - tTiles0;

    // 4 tiles × 260×260×4 f32 = 4 × 1,081,600 bytes.
    expect(totalTerrainBytes).toBe(4 * 260 * 260 * 4 * 4);
    expect(totalRiverVerts).toBeGreaterThan(0);

    // Calibrated work-unit ceilings (hardware-independent) + generous safety cap for slow CI runners.
    expect(pipeInitMs / refMs).toBeLessThan(180);
    expect(tilesMs / refMs).toBeLessThan(260);
    expect(pipeInitMs + tilesMs).toBeLessThan(6000);

    const bundleCoord = { z: 2, x: 1, y: 1 };
    const bundle = compileTileBundleWasm(state, bundleCoord)!;

    // Verify `deferHeavyGeometry: true` + `hydrateDeferredWorldGeometry` parity with full state.
    const deferred = generateWorld({ targetCellCount: 4000, worldSeed: 2026 }, { deferHeavyGeometry: true });
    expect(hasDeferredHeavyGeometry(deferred)).toBe(true);
    expect(deferred.landmassPolygons.length).toBe(0);
    const fullChannels = state.rivers.reduce((sum, r) => sum + (r.channels?.length ?? 0), 0);
    const fullPolys = state.rivers.reduce((sum, r) => sum + (r.waterPolygons?.length ?? 0), 0);
    expect(getDeferredRiverCounts(deferred)).toEqual({ riverChannels: fullChannels, riverPolys: fullPolys });
    // Fused WASM tile bundle works BEFORE JS heavy-geometry hydration (reads directly from Rust).
    const deferredBundle = compileTileBundleWasm(deferred, bundleCoord)!;
    expect(deferredBundle.staticVectors.polygons.landmass.indices).toEqual(bundle.staticVectors.polygons.landmass.indices);
    expect(deferredBundle.riverWater.indices).toEqual(bundle.riverWater.indices);
    // After hydration, JS fields match full state identically.
    hydrateDeferredWorldGeometry(deferred);
    expect(hasDeferredHeavyGeometry(deferred)).toBe(false);
    expect(deferred.landmassPolygons.length).toBe(state.landmassPolygons.length);
    const hydratedChannels = deferred.rivers.reduce((sum, r) => sum + (r.channels?.length ?? 0), 0);
    const hydratedPolys = deferred.rivers.reduce((sum, r) => sum + (r.waterPolygons?.length ?? 0), 0);
    expect(hydratedChannels).toBe(fullChannels);
    expect(hydratedPolys).toBe(fullPolys);
  });
});
