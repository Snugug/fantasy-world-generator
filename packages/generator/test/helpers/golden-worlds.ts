import type { WorldState } from '@fantasy-maps/core';
import { generateWorld, recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '../../src/index.js';
import { cachedWorld, hasCachedWorld } from './world-cache.js';

const buildContinents2026 = (): WorldState => generateWorld({ worldSeed: 2026, template: 'continents' });

/** The six golden worlds hashed by golden-determinism. Keys and parameters are fixed. */
export const GOLDEN_WORLDS: Readonly<Record<string, () => WorldState>> = {
  'continents-2026': buildContinents2026,
  'archipelago-7': () => generateWorld({ worldSeed: 7, template: 'archipelago' }),
  'mediterranean-424242-a4-portrait': () =>
    generateWorld({ worldSeed: 424242, template: 'mediterranean', formatId: 'a4', orientation: 'portrait' }),
  'rescale-2026-6000km': () => rescaleWorldState(cachedWorld('continents-2026', buildContinents2026), 6000),
  'climate-2026-subarctic-minus5': () =>
    recomputeWorldClimate(cachedWorld('continents-2026', buildContinents2026), { climateBand: 'subarctic', temperatureOffsetC: -5 }),
  'rotate-2026-1': () => rotateWorldState(cachedWorld('continents-2026', buildContinents2026), 1),
};

/** How each calibration world is generated (see CALIBRATION_WORLDS). */
export const CALIBRATION_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  'continents-2026': GOLDEN_WORLDS['continents-2026']!,
  'archipelago-7': GOLDEN_WORLDS['archipelago-7']!,
  'mediterranean-424242-a4-portrait': GOLDEN_WORLDS['mediterranean-424242-a4-portrait']!,
  'rescale-2026-6000km': GOLDEN_WORLDS['rescale-2026-6000km']!,
  'pangea-1': () => generateWorld({ worldSeed: 1, template: 'pangea' }),
  'shattered-215935': () => generateWorld({ worldSeed: 215935, template: 'shattered' }),
};

/** True when a calibration world's base dependency (if any) is already on disk. */
export const calibrationBuilderReady = (name: string): boolean =>
  name !== 'rescale-2026-6000km' || hasCachedWorld('continents-2026', buildContinents2026);

/**
 * Six worlds with genuinely different road networks, for the calibration targets (design §8). The
 * golden set carries continents-2026 three times (itself, a climate variant and a rotation), which
 * share one network, so it is not used for "n of six" targets.
 *
 * Each call gives a world of its own, read back from the worlds kept on disk (helpers/world-cache.ts)
 * once one run has generated it.
 */
export const CALIBRATION_WORLDS: Readonly<Record<string, () => WorldState>> = Object.fromEntries(
  Object.entries(CALIBRATION_BUILDERS).map(([name, build]) => [
    name,
    () => cachedWorld(name, build, CALIBRATION_BUILDERS, calibrationBuilderReady),
  ]),
);
