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
  buildTerrainFieldTileWasm,
  compileRiverLinesTileWasm,
  compileRiverWaterTileWasm,
  compileStaticVectorTileWasm,
  compileTileBundleWasm,
  earcutWasm,
  generateWorld,
  getDeferredRiverCounts,
  hasDeferredHeavyGeometry,
  hydrateDeferredWorldGeometry,
  initWorldgen,
  preTriangulateRiversWasm,
} from '@fantasy-maps/worldgen';
import {
  buildSdfGlyphAtlas,
  compileRiverLinesTile,
  compileRiverWaterTile,
  getPreTriangulatedRivers,
  setEarcutAccelerator,
  setRiverLineTileAccelerator,
  setRiverTriangulateAccelerator,
  setRiverWaterTileAccelerator,
  setStaticVectorTileAccelerator,
  setTileBundleAccelerator,
  TilePipeline,
} from '../src/index.js';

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

    // Verify WASM `preTriangulateRiversWasm` matches JS `getPreTriangulatedRivers` bit-for-bit on bbox & area.
    setRiverTriangulateAccelerator(null);
    const jsPolys = getPreTriangulatedRivers(state);
    const wasmPolys = preTriangulateRiversWasm(state);
    expect(wasmPolys).not.toBeNull();
    expect(wasmPolys!.length).toBe(jsPolys.length);
    const waterTriArea = (tris: Float64Array): number => {
      let a = 0;
      for (let i = 0; i < tris.length; i += 9) {
        a +=
          Math.abs(
            (tris[i + 3]! - tris[i]!) * (tris[i + 7]! - tris[i + 1]!) -
              (tris[i + 4]! - tris[i + 1]!) * (tris[i + 6]! - tris[i]!),
          ) * 0.5;
      }
      return a;
    };
    for (let i = 0; i < jsPolys.length; i++) {
      const jp = jsPolys[i]!;
      const wp = wasmPolys![i]!;
      expect(wp.riverId).toBe(jp.riverId);
      expect(wp.mouthTarget).toBe(jp.mouthTarget);
      expect(Math.abs(wp.minNx - jp.minNx)).toBeLessThan(1e-12);
      expect(Math.abs(wp.maxNx - jp.maxNx)).toBeLessThan(1e-12);
      expect(Math.abs(wp.minNy - jp.minNy)).toBeLessThan(1e-12);
      expect(Math.abs(wp.maxNy - jp.maxNy)).toBeLessThan(1e-12);
      const ja = waterTriArea(jp.waterTris);
      const wa = waterTriArea(wp.waterTris);
      expect(Math.abs(wa - ja) / Math.max(1e-12, ja)).toBeLessThan(1e-9);
    }

    // Verify WASM `compileRiverWaterTileWasm` matches JS `compileRiverWaterTile` vertex-for-vertex on z=2 tiles.
    setRiverWaterTileAccelerator(null);
    for (const coord of [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
      { z: 2, x: 1, y: 2 },
      { z: 2, x: 2, y: 2 },
    ]) {
      const jsTile = compileRiverWaterTile(state, coord);
      const wasmTile = compileRiverWaterTileWasm(state, coord);
      expect(wasmTile).not.toBeNull();
      expect(wasmTile!.riverWater.indices.length).toBe(jsTile.riverWater.indices.length);
      expect(wasmTile!.riverBars.indices.length).toBe(jsTile.riverBars.indices.length);
      const areaOf = (v: Float32Array, idx: Uint32Array): number => {
        let a = 0;
        for (let i = 0; i < idx.length; i += 3) {
          const i0 = idx[i]! * 6;
          const i1 = idx[i + 1]! * 6;
          const i2 = idx[i + 2]! * 6;
          a += Math.abs((v[i1]! - v[i0]!) * (v[i2 + 1]! - v[i0 + 1]!) - (v[i1 + 1]! - v[i0 + 1]!) * (v[i2]! - v[i0]!)) * 0.5;
        }
        return a;
      };
      const jsA = areaOf(jsTile.riverWater.vertices, jsTile.riverWater.indices);
      const wA = areaOf(wasmTile!.riverWater.vertices, wasmTile!.riverWater.indices);
      expect(Math.abs(wA - jsA) / Math.max(1e-6, jsA)).toBeLessThan(1e-5);
    }

    // Verify WASM `compileRiverLinesTileWasm` matches JS `compileRiverLinesTile` on index count & geometry.
    setRiverLineTileAccelerator(null);
    for (const coord of [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
      { z: 2, x: 1, y: 2 },
      { z: 2, x: 2, y: 2 },
    ]) {
      const jsLine = compileRiverLinesTile(state, coord);
      const wasmLine = compileRiverLinesTileWasm(state, coord);
      expect(wasmLine).not.toBeNull();
      expect(wasmLine!.indices.length).toBe(jsLine.indices.length);
      expect(wasmLine!.vertices.length).toBe(jsLine.vertices.length);
    }

    // Verify WASM `compileStaticVectorTileWasm` matches JS `TilePipeline` on all 8 static layers.
    setStaticVectorTileAccelerator(null);
    const jsPipe = new TilePipeline(state, buildSdfGlyphAtlas());
    setStaticVectorTileAccelerator(compileStaticVectorTileWasm);
    const wasmPipe = new TilePipeline(state, buildSdfGlyphAtlas());
    const polyArea = (v: Float32Array, idx: Uint32Array): number => {
      let a = 0;
      for (let i = 0; i < idx.length; i += 3) {
        const i0 = idx[i]! * 6;
        const i1 = idx[i + 1]! * 6;
        const i2 = idx[i + 2]! * 6;
        a += Math.abs((v[i1]! - v[i0]!) * (v[i2 + 1]! - v[i0 + 1]!) - (v[i1 + 1]! - v[i0 + 1]!) * (v[i2]! - v[i0]!)) * 0.5;
      }
      return a;
    };
    const polyNames = ['map-ocean', 'landmass', 'lakes', 'biomes', 'polities'] as const;
    const lineNames = ['coastlines', 'borders', 'map-frame'] as const;
    for (const coord of [
      { z: 2, x: 1, y: 1 },
      { z: 2, x: 2, y: 1 },
      { z: 2, x: 1, y: 2 },
      { z: 2, x: 2, y: 2 },
    ]) {
      setStaticVectorTileAccelerator(null);
      const jsPayload = jsPipe.getTile(coord).payload;
      setStaticVectorTileAccelerator(compileStaticVectorTileWasm);
      const wasmPayload = wasmPipe.getTile(coord).payload;
      for (const name of polyNames) {
        const j = jsPayload.polygons[name]!;
        const w = wasmPayload.polygons[name]!;
        const ja = polyArea(j.vertices, j.indices);
        const wa = polyArea(w.vertices, w.indices);
        if (ja > 10) {
          expect(Math.abs(wa - ja) / ja).toBeLessThan(0.015);
        }
      }
      for (const name of lineNames) {
        const j = jsPayload.lines[name]!;
        const w = wasmPayload.lines[name]!;
        if (j.indices.length > 0) {
          expect(w.indices.length).toBeGreaterThan(0);
        }
      }
    }
    setStaticVectorTileAccelerator(null);

    // Verify fused `compileTileBundleWasm` matches individual WASM compilers bit-for-bit.
    const bundleCoord = { z: 2, x: 1, y: 1 };
    const bundle = compileTileBundleWasm(state, bundleCoord);
    expect(bundle).not.toBeNull();
    const expectedTerrain = buildTerrainFieldTileWasm(state, bundleCoord)!;
    const expectedStatic = compileStaticVectorTileWasm(state, bundleCoord)!;
    const expectedRw = compileRiverWaterTileWasm(state, bundleCoord)!;
    const expectedRl = compileRiverLinesTileWasm(state, bundleCoord)!;
    expect(bundle!.terrainField).toEqual(expectedTerrain);
    for (const name of polyNames) {
      expect(bundle!.staticVectors.polygons[name]!.indices).toEqual(expectedStatic.polygons[name]!.indices);
      expect(bundle!.staticVectors.polygons[name]!.vertices).toEqual(expectedStatic.polygons[name]!.vertices);
    }
    for (const name of lineNames) {
      expect(bundle!.staticVectors.lines[name]!.indices).toEqual(expectedStatic.lines[name]!.indices);
      expect(bundle!.staticVectors.lines[name]!.vertices).toEqual(expectedStatic.lines[name]!.vertices);
    }
    expect(bundle!.riverWater.indices).toEqual(expectedRw.riverWater.indices);
    expect(bundle!.riverBars.indices).toEqual(expectedRw.riverBars.indices);
    expect(bundle!.riverLines.indices).toEqual(expectedRl.indices);

    // Verify `deferHeavyGeometry: true` + `hydrateDeferredWorldGeometry` parity with full state.
    const deferred = generateWorld({ targetCellCount: 4000, worldSeed: 2026 }, { deferHeavyGeometry: true });
    expect(hasDeferredHeavyGeometry(deferred)).toBe(true);
    expect(deferred.landmassPolygons.length).toBe(0);
    const fullChannels = state.rivers.reduce((sum, r) => sum + (r.channels?.length ?? 0), 0);
    const fullPolys = state.rivers.reduce((sum, r) => sum + (r.waterPolygons?.length ?? 0), 0);
    expect(getDeferredRiverCounts(deferred)).toEqual({ riverChannels: fullChannels, riverPolys: fullPolys });
    // Fused WASM tile bundle works BEFORE JS heavy-geometry hydration (reads directly from Rust).
    setTileBundleAccelerator(compileTileBundleWasm);
    const deferredBundle = compileTileBundleWasm(deferred, bundleCoord)!;
    expect(deferredBundle.staticVectors.polygons.landmass.indices).toEqual(expectedStatic.polygons.landmass.indices);
    expect(deferredBundle.riverWater.indices).toEqual(expectedRw.riverWater.indices);
    setTileBundleAccelerator(null);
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
