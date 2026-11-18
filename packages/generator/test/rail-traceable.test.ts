import { describe, expect, it } from 'vitest';
import { computeWorldBounds, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '../src/index.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { nearParallelRunning, windingStretches } from './helpers/rail-geometry.js';

/**
 * A reader can trace each rail line from end to end at a glance (design §10, fix round 2): track
 * does not wander between two stations, and two tracks do not run beside each other. Measured on
 * every calibration world and on the owner's world (the app's options for seed 2026, continents).
 */

const WORLDS: Readonly<Record<string, () => WorldState>> = {
  ...CALIBRATION_WORLDS,
  'owner-continents-2026-3200km': () =>
    generateWorld({
      worldSeed: 2026,
      template: 'continents',
      aspectPreset: '16:9',
      formatId: '16:9',
      orientation: 'landscape',
      rotationQuarterTurns: 0,
      mapWidthKm: 3200,
      climateBand: 'temperate',
      temperatureOffsetC: 0,
      bounds: computeWorldBounds({ aspect: '16:9', mapWidthKm: 3200, climateBand: 'temperate' }),
      targetCellCount: 32000,
      polityCount: 8,
      settlementCount: 'auto',
    }),
};

/** A stretch between two consecutive stations is at most this many times the straight distance between them. */
const MAX_STRETCH_DETOUR = 1.4;

/**
 * Stretches longer than that because the ground forces it, by world, each with its reason. A
 * stretch is listed only after looking at it on the map.
 */
const FORCED_DETOURS: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

const cache = new Map<string, WorldState>();
const world = (name: string): WorldState => {
  let w = cache.get(name);
  if (!w) {
    w = WORLDS[name]!();
    cache.set(name, w);
  }
  return w;
};

const names = Object.keys(WORLDS);

describe('rail: each line can be traced at a glance', () => {
  it.each(names)('%s: no stretch between two stations wanders, except where the ground forces it', (name) => {
    const forced = FORCED_DETOURS[name] ?? {};
    const wandering = windingStretches(world(name), MAX_STRETCH_DETOUR).map((line) => line.split(':')[0]!);
    expect(wandering.filter((stretch) => !(stretch in forced))).toEqual([]);
    // A listed stretch that no longer winds is taken off the list.
    expect(Object.keys(forced).filter((stretch) => !wandering.includes(stretch))).toEqual([]);
  }, 300_000);

  it.each(names)('%s: no two tracks run beside each other away from stations', (name) => {
    expect(nearParallelRunning(world(name))).toEqual([]);
  }, 300_000);
});
