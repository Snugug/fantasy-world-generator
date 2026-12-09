import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashSources, TILE_SOURCES, WORLD_SOURCES } from '../scripts/cache-fingerprints';

// Worlds are kept, and saves stamped, under the world fingerprint: whatever can change the world the
// same settings give must change it, so an old kept world or save is never taken for this one's.
describe('the world fingerprint', () => {
  function tree(): { dir: string; write: (rel: string, text: string) => void } {
    const dir = mkdtempSync(join(tmpdir(), 'fm-fp-'));
    const write = (rel: string, text: string) => {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    for (const p of [
      'core/src/a.ts',
      'generator/src/b.ts',
      'tiles/src/c.ts',
      'app/src/worker/world-stages.ts',
      'app/src/lib/map-a11y/worker-helpers.ts',
      'app/src/lib/map-a11y/worker-helpers/extract-natural-landmarks.ts',
      'worldgen/src/index.ts',
      'worldgen/crate/Cargo.lock',
      'worldgen/crate/js/src/lib.rs',
      'worldgen/crate/worldgen/src/lib.rs',
      'worldgen/crate/wasm/src/lib.rs',
    ]) {
      write(p, p);
    }
    return { dir, write };
  }

  it('changes with the fixed route, not only with the generator', () => {
    const { dir, write } = tree();
    try {
      const before = hashSources(dir, WORLD_SOURCES);
      const tilesBefore = hashSources(dir, TILE_SOURCES);
      write('app/src/worker/world-stages.ts', 'another route');
      expect(hashSources(dir, WORLD_SOURCES)).not.toBe(before);
      expect(hashSources(dir, TILE_SOURCES)).not.toBe(tilesBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('changes with the Rust/WASM generator the app runs', () => {
    const { dir, write } = tree();
    try {
      const before = hashSources(dir, WORLD_SOURCES);
      const tilesBefore = hashSources(dir, TILE_SOURCES);
      write('worldgen/crate/worldgen/src/gen/roads.rs', 'a fix');
      expect(hashSources(dir, WORLD_SOURCES)).not.toBe(before);
      expect(hashSources(dir, TILE_SOURCES)).not.toBe(tilesBefore);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is the same wherever the checkout is', () => {
    const a = tree();
    const b = tree();
    try {
      expect(hashSources(a.dir, WORLD_SOURCES)).toBe(hashSources(b.dir, WORLD_SOURCES));
    } finally {
      rmSync(a.dir, { recursive: true, force: true });
      rmSync(b.dir, { recursive: true, force: true });
    }
  });
});
