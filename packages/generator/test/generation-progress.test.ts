import { describe, expect, it } from 'vitest';
import { generateWorld, type GenerationProgressEvent } from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';

// The stage names and their order are the design's (session persistence and loading design, §5.4),
// not read from the code: a generator that reports other stages, or in another order, must fail here.
const DESIGN_STAGES = ['mesh', 'topology', 'climate-hydrology', 'biomes', 'settlements-polities', 'routes-economies'];

// Neither claim depends on the size of the world, so a small one is used.
const SMALL_WORLD = { worldSeed: 2026, targetCellCount: 2500 } as const;

describe('generation progress', () => {
  it('reports every stage starting and then ending, in the order the stages run', () => {
    const events: GenerationProgressEvent[] = [];
    generateWorld(SMALL_WORLD, { onProgress: (e) => events.push(e) });
    expect(events).toEqual(
      DESIGN_STAGES.flatMap((stage, index) => [
        { stage, index, total: 6, phase: 'start' },
        { stage, index, total: 6, phase: 'end' },
      ]),
    );
  });

  it('listening to progress does not change the world that is generated', () => {
    const plain = hashWorldState(generateWorld(SMALL_WORLD));
    const listened = hashWorldState(generateWorld(SMALL_WORLD, { onProgress: () => {} }));
    expect(listened).toBe(plain);
  });
});
