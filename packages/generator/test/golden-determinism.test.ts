import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { generateWorld, recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'golden-world-hashes.json');

const cases: Record<string, () => WorldState> = {
  'continents-2026': () => generateWorld({ worldSeed: 2026, template: 'continents' }),
  'archipelago-7': () => generateWorld({ worldSeed: 7, template: 'archipelago' }),
  'mediterranean-424242-a4-portrait': () =>
    generateWorld({ worldSeed: 424242, template: 'mediterranean', formatId: 'a4', orientation: 'portrait' }),
  'rescale-2026-6000km': () => rescaleWorldState(generateWorld({ worldSeed: 2026 }), 6000),
  'climate-2026-subarctic-minus5': () =>
    recomputeWorldClimate(generateWorld({ worldSeed: 2026 }), { climateBand: 'subarctic', temperatureOffsetC: -5 }),
  'rotate-2026-1': () => rotateWorldState(generateWorld({ worldSeed: 2026 }), 1),
};

describe('golden determinism', () => {
  it('golden world hashes are unchanged', { timeout: 300_000 }, () => {
    const fixture: Record<string, string> = existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, 'utf8')) : {};
    let recorded = false;
    for (const [name, build] of Object.entries(cases)) {
      const hash = hashWorldState(build());
      if (fixture[name] === undefined) {
        fixture[name] = hash;
        recorded = true;
      } else {
        expect(hash, name).toBe(fixture[name]);
      }
    }
    if (recorded) {
      writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 2)}\n`);
      throw new Error('golden recorded — re-run');
    }
  });
});
