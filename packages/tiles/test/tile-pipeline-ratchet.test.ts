/**
 * `TilePipeline` regression ratchet: tile compile time normalized by a fixed JS reference loop, so
 * slow-walking regressions fail on any machine without wall-clock flakes, and the deferred heavy
 * geometry path checked against the full world.
 */
import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import {
  compileTileBundleWasm,
  generateWorld,
  getDeferredRiverCounts,
  hasDeferredHeavyGeometry,
  hydrateDeferredWorldGeometry,
  initWorldgen,
} from '@fantasy-maps/worldgen';
import { buildSdfGlyphAtlas, TilePipeline } from '../src/index.js';

function calibrateJsRefMs(): number {
  const t0 = performance.now();
  let acc = 1.0;
  for (let i = 1; i <= 400_000; i++) {
    acc = Math.sqrt(acc * 0.999999 + (i & 1023) * 1e-4 + 1e-6);
  }
  if (acc < 0) throw new Error('unreachable');
  return Math.max(0.5, performance.now() - t0);
}

describe('TilePipeline performance ratchet', () => {
  it('TilePipeline compiles 4 overview tiles within calibrated budget', async () => {
    await initWorldgen();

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
