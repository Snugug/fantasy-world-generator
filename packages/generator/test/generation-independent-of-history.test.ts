import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { generateWorld, rescaleWorldState } from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';
import { cachedWorld } from './helpers/world-cache.js';

/**
 * A world depends only on its recipe. World saves rebuild a world from its recipe and must get the
 * same world, so nothing generated before it in the same process (other seeds, other templates, a
 * world rescaled in place) may change it.
 */
const names = (state: WorldState) => ({
  settlements: state.settlements.map((s) => s.name),
  polities: state.polities.map((p) => p.name),
});

/** A small world with every stage running, transport included, so the test stays fast. */
const SMALL = { targetCellCount: 2000, polityCount: 3, settlementCount: 20 };

describe('world generation is independent of earlier worlds', () => {
  it('seed 2026 is the same world after other worlds were generated and rescaled in the process', () => {
    const fresh = cachedWorld('history-independence-small-2026', () => generateWorld({ worldSeed: 2026, ...SMALL }));

    const other = generateWorld({ worldSeed: 7, ...SMALL });
    rescaleWorldState(other, 6000);
    generateWorld({ worldSeed: 7, template: 'archipelago', ...SMALL });

    const again = generateWorld({ worldSeed: 2026, ...SMALL });
    expect(names(again)).toEqual(names(fresh));
    expect(hashWorldState(again)).toBe(hashWorldState(fresh));
  }, 60_000);
});
