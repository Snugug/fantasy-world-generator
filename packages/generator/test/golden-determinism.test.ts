import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GOLDEN_WORLDS } from './helpers/golden-worlds.js';
import { hashWorldState } from './helpers/hash-world.js';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'golden-world-hashes.json');

const cases = GOLDEN_WORLDS;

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
