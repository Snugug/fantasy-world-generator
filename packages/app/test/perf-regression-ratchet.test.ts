/**
 * Anti-papercut architectural, bundle-size, and critical-path regression ratchet.
 *
 * Guards against the specific regressions that silently degrade cold load or re-introduce
 * legacy JS tile/rendering code paths:
 * 1. Re-adding legacy `@fantasy-maps/renderer`, `@fantasy-maps/tiles`, `tile.worker`, or JS
 *    `SpatialQueryEngine` imports into the app or worker.
 * 2. Bypassing `OffscreenCanvas` / `StudioRendererClient` in the main thread.
 * 3. Re-adding skipped stages (`spatial-index`) to `TAIL_STAGES` or letting `DEFAULT_STAGE_WEIGHTS_MS` drift.
 * 4. WASM binary size bloat (`fmg_wasm_bg.wasm`), missing COOP/COEP headers, or re-introducing
 *    slow math primitives (`pow` or `f64::hypot` in the generator).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STAGE_WEIGHTS_MS, stagesForMode } from '../src/lib/loading-progress.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function listCodeFiles(relDir: string): string[] {
  const absDir = path.join(REPO_ROOT, relDir);
  if (!fs.existsSync(absDir)) return [];
  return fs
    .readdirSync(absDir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|svelte|js|mjs)$/.test(f))
    .map((f) => path.join(relDir, f));
}

describe('anti-papercut startup & pure-Rust renderer regression ratchet', () => {
  it('a generate run shows the generator stages, then the tile stages, and nothing after the map', () => {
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
  });

  it('keeps DEFAULT_STAGE_WEIGHTS_MS tightly calibrated to current cold-load measurements', () => {
    const totalMs = stagesForMode('generate').reduce((sum, st) => sum + DEFAULT_STAGE_WEIGHTS_MS[st], 0);
    expect(DEFAULT_STAGE_WEIGHTS_MS['climate-hydrology']).toBeLessThanOrEqual(820);
    expect(DEFAULT_STAGE_WEIGHTS_MS['routes-economies']).toBeLessThanOrEqual(2250);
    expect(DEFAULT_STAGE_WEIGHTS_MS['tile-pipeline']).toBeLessThanOrEqual(150);
    expect(DEFAULT_STAGE_WEIGHTS_MS['first-tiles']).toBeLessThanOrEqual(380);
    expect(totalMs).toBeLessThanOrEqual(3950);
    const timingsSliceSrc = readRepoFile('packages/app/src/lib/persistence/slices/perf-stage-timings.ts');
    const verMatch = timingsSliceSrc.match(/version:\s*(\d+)/);
    expect(Number(verMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(7);
  });

  it('enforces zero legacy @fantasy-maps/renderer, @fantasy-maps/tiles, tile.worker, or SpatialQueryEngine imports in app lib and worker', () => {
    const appLibFiles = listCodeFiles('packages/app/src/lib');
    const appTestFiles = listCodeFiles('packages/app/test');
    const workerFiles = listCodeFiles('packages/app/src/worker');

    const legacyImportRe = /from\s+['"]@fantasy-maps\/(renderer|tiles)['"]|tile\.worker|\bSpatialQueryEngine\b/;

    const libOffenders = appLibFiles.filter((f) => legacyImportRe.test(readRepoFile(f)));
    expect(libOffenders).toEqual([]);

    const testOffenders = appTestFiles.filter((f) => {
      if (f.endsWith('perf-regression-ratchet.test.ts')) return false;
      return legacyImportRe.test(readRepoFile(f));
    });
    expect(testOffenders).toEqual([]);

    const workerOffenders = workerFiles.filter((f) => legacyImportRe.test(readRepoFile(f)));
    expect(workerOffenders).toEqual([]);
  });

  it('wires StudioRendererClient via OffscreenCanvas and resident worker rendering without JS tile queues', () => {
    const clientSrc = readRepoFile('packages/app/src/lib/renderer/studio-renderer-client.ts');
    expect(clientSrc).toMatch(/transferControlToOffscreen\s*\(/);
    expect(clientSrc).toMatch(/type:\s*'attachCanvas'/);
    expect(clientSrc).toMatch(/type:\s*'renderFrame'/);

    const storeMsgSrc = readRepoFile('packages/app/src/lib/worldStore/world-studio-store-handle-worker-message.ts');
    expect(storeMsgSrc).toMatch(/case\s*'frameRendered':/);
    expect(storeMsgSrc).toMatch(/case\s*'capturedRgba':/);
    expect(storeMsgSrc).not.toMatch(/uploadTile|patchTilePolygon/);

    const workerSrc = listCodeFiles('packages/app/src/worker')
      .map((f) => readRepoFile(f))
      .join('\n');
    expect(workerSrc).toMatch(/attachCanvas/);
    expect(workerSrc).toMatch(/frameRendered/);
  });

  it('enforces the WASM binary size ratchet and COOP/COEP cross-origin isolation', () => {
    const wasmPath = path.join(REPO_ROOT, 'packages/worldgen/wasm/fmg_wasm_bg.wasm');
    const stat = fs.statSync(wasmPath);
    // Current dist Rayon+atomics+SIMD128+WebGL2-renderer+spatial-hit stripped binary is ~9.89 MB (ceiling = 10.2 MB).
    expect(stat.size).toBeGreaterThan(1_000_000);
    expect(stat.size).toBeLessThanOrEqual(10_200_000);

    const initWorker = readRepoFile('packages/app/src/worker/init-worldgen.ts');
    expect(initWorker).toMatch(/deferThreadPool\s*:\s*true/);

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
    const srcDir = path.join(REPO_ROOT, 'packages/worldgen/crate/worldgen/src');
    const files = fs.readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.rs'));
    expect(files.length).toBeGreaterThan(100);
    const offenders = files.filter((f) => /\.hypot\(|f64::hypot\(|\bpow\(/.test(fs.readFileSync(path.join(srcDir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
