import { describe, expect, it } from 'vitest';
import {
  GENERATION_STAGES,
  generateWorld,
  type GenerationProgressEvent,
} from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';

describe('generateWorld onProgress', () => {
  it('emits start/end for every stage in order', () => {
    const events: GenerationProgressEvent[] = [];
    generateWorld({ worldSeed: 2026 }, { onProgress: (e) => events.push(e) });
    expect(events).toHaveLength(12);
    const expected = GENERATION_STAGES.flatMap((stage, index) => [
      { stage, index, total: 6, phase: 'start' },
      { stage, index, total: 6, phase: 'end' },
    ]);
    expect(events).toEqual(expected);
  });

  it('output identical with and without onProgress', () => {
    const plain = hashWorldState(generateWorld({ worldSeed: 2026 }));
    const hooked = hashWorldState(generateWorld({ worldSeed: 2026 }, { onProgress: () => {} }));
    expect(hooked).toBe(plain);
  });
});
