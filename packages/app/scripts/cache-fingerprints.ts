import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The source that decides what a world is, relative to the packages directory: core types,
 * the Rust/WASM world generator (`packages/worldgen`), and the fixed route the worker builds every
 * world by from its settings (base, then Width, then Latitude/Regime). A change to any of them can
 * change the world the same settings give, so worlds kept and saves made under another fingerprint
 * are never opened as this one's.
 */
export const WORLD_SOURCES: readonly string[] = [
  'core/src',
  'app/src/worker/world-stages.ts',
  'worldgen/src',
  'worldgen/crate/Cargo.lock',
  'worldgen/crate/js/src',
  'worldgen/crate/worldgen/src',
  'worldgen/crate/wasm/src',
];

/** The source that decides what a compiled tile is: the world's, natural landmarks extraction, and the tile compiler. */
export const TILE_SOURCES: readonly string[] = [
  ...WORLD_SOURCES,
  'tiles/src',
  'app/src/lib/map-a11y/worker-helpers.ts',
  'app/src/lib/map-a11y/worker-helpers',
];

/** A fingerprint of every file under `sources` (files or directories, relative to `packagesDir`). */
export function hashSources(packagesDir: string, sources: readonly string[]): string {
  const hash = createHash('sha1');
  const add = (path: string): void => {
    if (!statSync(path).isDirectory()) {
      hash.update(path.slice(packagesDir.length)).update(readFileSync(path));
      return;
    }
    for (const entry of readdirSync(path).sort()) add(join(path, entry));
  };
  for (const source of sources) add(join(packagesDir, source));
  return hash.digest('hex').slice(0, 16);
}
