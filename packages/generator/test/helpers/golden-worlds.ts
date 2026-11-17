import type { WorldState } from '@fantasy-maps/core';
import { generateWorld, recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '../../src/index.js';

/** The six golden worlds: hashed by golden-determinism, measured by the calibration targets. */
export const GOLDEN_WORLDS: Readonly<Record<string, () => WorldState>> = {
  'continents-2026': () => generateWorld({ worldSeed: 2026, template: 'continents' }),
  'archipelago-7': () => generateWorld({ worldSeed: 7, template: 'archipelago' }),
  'mediterranean-424242-a4-portrait': () =>
    generateWorld({ worldSeed: 424242, template: 'mediterranean', formatId: 'a4', orientation: 'portrait' }),
  'rescale-2026-6000km': () => rescaleWorldState(generateWorld({ worldSeed: 2026 }), 6000),
  'climate-2026-subarctic-minus5': () =>
    recomputeWorldClimate(generateWorld({ worldSeed: 2026 }), { climateBand: 'subarctic', temperatureOffsetC: -5 }),
  'rotate-2026-1': () => rotateWorldState(generateWorld({ worldSeed: 2026 }), 1),
};
