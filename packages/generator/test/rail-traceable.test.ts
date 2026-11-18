import { describe, expect, it } from 'vitest';
import { nearParallelRunning, windingStretches } from './helpers/rail-geometry.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * A reader can trace each rail line from end to end at a glance (design §10, fix round 2): track
 * does not wander between two stations, and two tracks do not run beside each other. Measured on
 * every calibration world and on the owner's world (the app's options for seed 2026, continents).
 */

/** A stretch between two consecutive stations is at most this many times the straight distance between them. */
const MAX_STRETCH_DETOUR = 1.4;

/**
 * Stretches longer than that because the ground forces it, by world, each with its reason. A
 * stretch is listed only after looking at it on the map.
 */
const FORCED_DETOURS: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

const names = Object.keys(RAIL_WORLDS);
/** The default, and a mature railway age, where there is the most rail for the measures to bite on. */
const MATURITIES = [0.5, 1];

describe('rail: each line can be traced at a glance', () => {
  it.each(names)('%s: no stretch between two stations wanders, except where the ground forces it', (name) => {
    const forced = FORCED_DETOURS[name] ?? {};
    const wandering = new Set<string>();
    for (const m of MATURITIES) {
      const here = windingStretches(railWorld(name, m), MAX_STRETCH_DETOUR).map((line) => line.split(':')[0]!);
      expect(here.filter((stretch) => !(stretch in forced)), `maturity ${m}`).toEqual([]);
      for (const stretch of here) wandering.add(stretch);
    }
    // A listed stretch that no longer winds is taken off the list.
    expect(Object.keys(forced).filter((stretch) => !wandering.has(stretch))).toEqual([]);
  }, 600_000);

  it.each(names)('%s: no two tracks run beside each other away from stations', (name) => {
    for (const m of MATURITIES) expect(nearParallelRunning(railWorld(name, m)), `maturity ${m}`).toEqual([]);
  }, 600_000);
});
