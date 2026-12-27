// The Realms tab lets the owner type how many towns ("burgs") a world has, in place of Auto. The
// number typed is the number made: that is what the control says it does. If this fails, fix the
// generator; do not edit the count to match the output.
import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/index.js';

describe('a world asked for a number of settlements', () => {
  it('has exactly that many', () => {
    const world = generateWorld({ worldSeed: 2026, targetCellCount: 3000, settlementCount: 40 });
    expect(world.settlements).toHaveLength(40);
  });
});
