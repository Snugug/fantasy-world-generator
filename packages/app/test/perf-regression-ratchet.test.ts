/**
 * Anti-papercut architectural, bundle-size, and critical-path regression ratchet.
 *
 * Guards against the specific regressions that silently slow cold load without tripping loose
 * wall-clock timeouts:
 * 1. Re-introducing secondary post-reveal generation (`stageTransport: true` / late rail pop-in).
 * 2. Re-adding skipped stages (`spatial-index`) to `TAIL_STAGES` or letting `DEFAULT_STAGE_WEIGHTS_MS` drift.
 * 3. Stalling pre-paint `first-tiles` with `SpatialQueryEngine`, `tile.worker` `structuredClone`
 *    hydration, or IndexedDB flush transactions before `firstTilesReady`.
 * 4. WASM binary size bloat (`fmg_wasm_bg.wasm`) or re-introducing slow math primitives
 *    (`pow(dx, 2.0)` in `Delaunay::step`, `Math.hypot` in `river-line-mesh.ts`, `.hypot` in `route_clearance.rs`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { CompiledTilePayload } from '@fantasy-maps/tiles';
import { DEFAULT_STAGE_WEIGHTS_MS, stagesForMode } from '../src/lib/loading-progress.js';
import { TileCacheDb } from '../src/worker/tile-cache-db.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function makeDummyPayload(z: number, x: number, y: number): CompiledTilePayload {
  return {
    coord: { z, x, y },
    terrainField: new Float32Array([10, 500, 15, 1]),
    polygons: {},
    lines: {},
    symbols: {},
  };
}

describe('anti-papercut startup & critical-path regression ratchet', () => {
  it('enforces single-pass world generation with zero secondary post-reveal transport pass', () => {
    const stages = stagesForMode('generate');
    expect(stages).toEqual([
      'mesh',
      'topology',
      'climate-hydrology',
      'biomes',
      'settlements-polities',
      'routes-economies',
      'tile-pipeline',
      'first-tiles',
    ]);
    expect(stages).not.toContain('spatial-index');
    expect(stages).not.toContain('transport-networks');

    const openKept = readRepoFile('packages/app/src/worker/world.worker/open-kept-world.ts');
    expect(openKept).not.toMatch(/stageTransport\s*:\s*true/);
    expect(openKept).not.toMatch(/startTransportJob\s*\(/);
  });

  it('keeps DEFAULT_STAGE_WEIGHTS_MS tightly calibrated to current cold-load measurements', () => {
    const totalMs = stagesForMode('generate').reduce((sum, st) => sum + DEFAULT_STAGE_WEIGHTS_MS[st], 0);
    // Ratchet ceilings: only tighten after verified speedups, never loosen to hide regressions.
    expect(DEFAULT_STAGE_WEIGHTS_MS['climate-hydrology']).toBeLessThanOrEqual(820);
    expect(DEFAULT_STAGE_WEIGHTS_MS['routes-economies']).toBeLessThanOrEqual(2250);
    expect(DEFAULT_STAGE_WEIGHTS_MS['tile-pipeline']).toBeLessThanOrEqual(150);
    expect(DEFAULT_STAGE_WEIGHTS_MS['first-tiles']).toBeLessThanOrEqual(380);
    expect(totalMs).toBeLessThanOrEqual(3950);
    const timingsSliceSrc = readRepoFile('packages/app/src/lib/persistence/slices/perf-stage-timings.ts');
    const verMatch = timingsSliceSrc.match(/version:\s*(\d+)/);
    expect(Number(verMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(7);
  });

  it('holds IndexedDB flushes while paused during first-tiles while still serving in-memory cache hits', async () => {
    const openSpy = vi.fn(() => {
      throw new Error('IDB open must not run while flush is paused before firstTilesReady');
    });
    const fakeIdb = { open: openSpy } as unknown as IDBFactory;
    const db = new TileCacheDb({ indexedDB: fakeIdb, flushDelayMs: 5 });

    db.setFlushPaused(true);
    for (let i = 0; i < 20; i++) {
      db.queueTileSave('scope-test', makeDummyPayload(2, i, 0));
    }
    await new Promise((r) => setTimeout(r, 25));

    // Even past the >=16 auto-flush threshold and flushDelayMs, zero IDB opens occur pre-paint.
    expect(openSpy).not.toHaveBeenCalled();
    expect(db.pendingTiles.size).toBe(20);

    // Queued tiles are still served directly from memory without touching IndexedDB.
    const hit = await db.loadTile('scope-test', { z: 2, x: 3, y: 0 });
    expect(hit).not.toBeNull();
    expect(hit!.terrainField[0]).toBe(10);
    expect(openSpy).not.toHaveBeenCalled();

    // Unpausing immediately triggers flush scheduling.
    db.setFlushPaused(false);
    await new Promise((r) => setTimeout(r, 25));
    expect(openSpy).toHaveBeenCalled();
  });

  it('gates SpatialQueryEngine, tile.worker pool hydration, and IDB flush behind firstTilesReady', () => {
    const handleReq = readRepoFile('packages/app/src/worker/world.worker/handle-request.ts');
    const poolHydrate = readRepoFile(
      'packages/app/src/worker/world.worker/ensure-pool-hydrated-for-current-world.ts',
    );
    const installPipe = readRepoFile(
      'packages/app/src/worker/world.worker/install-active-world-pipeline.ts',
    );
    const finishTiles = readRepoFile(
      'packages/app/src/lib/worldStore/world-studio-store-save-world.ts',
    );

    expect(finishTiles).toMatch(/self\.post\(\{\s*type:\s*'firstTilesReady'\s*\}\)/);
    expect(installPipe).toMatch(/firstTilesReady\.now\s*=\s*false/);
    expect(installPipe).toMatch(/tileCacheDb\.setFlushPaused\(true\)/);
    expect(handleReq).toMatch(/!firstTilesReady\.now/);
    expect(handleReq).toMatch(/tileCacheDb\.setFlushPaused\(false\)/);
    expect(poolHydrate).toMatch(/if\s*\(!firstTilesReady\.now\)/);
  });

  it('enforces single- and multi-threaded WASM binary size ratchets and COOP/COEP cross-origin isolation', () => {
    const wasmPath = path.join(REPO_ROOT, 'packages/worldgen/wasm/fmg_wasm_bg.wasm');
    const stat = fs.statSync(wasmPath);
    // Current dist SIMD128 stripped binary (incl. #66 rail + #67 meander solvers) is ~7.90 MB.
    expect(stat.size).toBeGreaterThan(1_000_000);
    expect(stat.size).toBeLessThanOrEqual(8_100_000);

    const wasmMtPath = path.join(REPO_ROOT, 'packages/worldgen/wasm-mt/fmg_wasm_bg.wasm');
    const statMt = fs.statSync(wasmMtPath);
    // Current dist Rayon+atomics+SIMD128 stripped binary is ~8.86 MB (ceiling = 9.05 MB).
    expect(statMt.size).toBeGreaterThan(1_000_000);
    expect(statMt.size).toBeLessThanOrEqual(9_050_000);

    // Guard overlapped Rayon boot, zero-copy JSB stage snapshots, Rust vector/river/bundle tile
    // compilers, SDF prewarming, and deferred heavy-geometry hydration past first paint.
    const initMt = readRepoFile('packages/app/src/worker/init-worldgen-mt.ts');
    expect(initMt).toMatch(/deferThreadPool\s*:\s*true/);
    const worldWorker = readRepoFile('packages/app/src/worker/world.worker.ts');
    expect(worldWorker).toMatch(/setRiverWaterTileAccelerator\s*\(\s*compileRiverWaterTileWasm\s*\)/);
    expect(worldWorker).toMatch(/setRiverLineTileAccelerator\s*\(\s*compileRiverLinesTileWasm\s*\)/);
    expect(worldWorker).toMatch(/setStaticVectorTileAccelerator\s*\(\s*compileStaticVectorTileWasm\s*\)/);
    expect(worldWorker).toMatch(/setTileBundleAccelerator\s*\(\s*compileTileBundleWasm\s*\)/);
    const handleTile = readRepoFile('packages/app/src/worker/world.worker/handle-tile-request.ts');
    expect(handleTile).toMatch(/deferHeavyGeometry\s*:\s*true/);
    expect(handleTile).toMatch(/onIdleWhilePoolBoots\s*:\s*prewarmDefaultSdfGlyphs/);
    expect(handleTile).toMatch(/snapshot\s*:\s*\(state\)\s*=>\s*getCachedWorldJsbBytes\(state\)/);
    expect(handleTile).toMatch(/restore\s*:\s*\(bytes\)\s*=>\s*decodeWorldFromJsb\(bytes\)/);
    const handleReq = readRepoFile('packages/app/src/worker/world.worker/handle-request.ts');
    expect(handleReq).toMatch(/hydrateDeferredWorldGeometry\s*\(/);
    const openKept = readRepoFile('packages/app/src/worker/world.worker/open-kept-world.ts');
    const buildWorldFn = openKept.slice(openKept.indexOf('export async function buildWorld'));
    expect(buildWorldFn).not.toMatch(/loadCachedGlyphAtlas\s*\(/);

    // Guard COOP/COEP headers for SharedArrayBuffer multi-threaded WASM in both Firebase Hosting & Vite.
    const firebaseJson = readRepoFile('firebase.json');
    expect(firebaseJson).toMatch(/"Cross-Origin-Opener-Policy"\s*,\s*"value"\s*:\s*"same-origin"/);
    expect(firebaseJson).toMatch(/"Cross-Origin-Embedder-Policy"\s*,\s*"value"\s*:\s*"require-corp"/);
    const viteCfg = readRepoFile('packages/app/vite.config.ts');
    expect(viteCfg).toMatch(/'Cross-Origin-Opener-Policy'\s*:\s*'same-origin'/);
    expect(viteCfg).toMatch(/'Cross-Origin-Embedder-Policy'\s*:\s*'require-corp'/);
    const indexHtml = readRepoFile('packages/app/index.html');
    const fontLinks = indexHtml.match(/<link[^>]*rel="stylesheet"[^>]*fonts\.googleapis\.com[^>]*>/g) ?? [];
    expect(fontLinks.length).toBeGreaterThan(0);
    for (const tag of fontLinks) {
      expect(tag).toMatch(/crossorigin="anonymous"/);
    }
  });

  it('prevents re-introduction of known slow transcendental calls in hot inner loops', () => {
    const delaunaySrc = readRepoFile(
      'packages/worldgen/crate/worldgen/src/gen/vendor/d3_delaunay/delaunay.rs',
    );
    const stepFn = delaunaySrc.slice(delaunaySrc.indexOf('pub(crate) fn step('));
    expect(stepFn.slice(0, stepFn.indexOf('pub fn hull_polygon'))).not.toMatch(/\bpow\(/);

    const riverMeshSrc = readRepoFile('packages/tiles/src/river-line-mesh.ts');
    expect(riverMeshSrc).not.toMatch(/\bMath\.hypot\(/);

    const clearanceSrc = readRepoFile(
      'packages/worldgen/crate/worldgen/src/gen/rural_economy/route_clearance.rs',
    );
    expect(clearanceSrc).not.toMatch(/\.hypot\(/);
  });
});
