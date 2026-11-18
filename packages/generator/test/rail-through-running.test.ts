import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES } from '../src/index.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import {
  geometryCrossings,
  measureThroughRunning,
  railOf,
  routesRevisitingACell,
  stepsOverRulingGradient,
} from './helpers/rail-geometry.js';

/**
 * A rail line is one continuous alignment through its stations (design §10, fix round 2). Measured
 * on route `coordinates`, the geometry the app draws: a station is a vertex of the line like any
 * other, so the tangents of the tracks that continue each other there may turn no more than the
 * open-country limit per vertex. A new line joins the network along an existing track or carries on
 * from the end of one; tracks may meet at any angle only at a capital terminus, at most one capital
 * in six. The ruling gradient is a limit outside the summit-tunnel envelope.
 */

const LIMIT_DEG = RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg;

const cache = new Map<string, WorldState>();
const world = (name: string): WorldState => {
  let w = cache.get(name);
  if (!w) {
    w = CALIBRATION_WORLDS[name]!();
    cache.set(name, w);
  }
  return w;
};

const names = Object.keys(CALIBRATION_WORLDS);

describe('rail: lines run straight through stations', () => {
  it.each(names)('%s: at a station with two tracks the line carries straight on', (name) => {
    expect(measureThroughRunning(world(name), LIMIT_DEG).corners).toEqual([]);
  }, 300_000);

  it.each(names)('%s: at a junction every track has an onward track; only a capital may be a terminus, at most one capital in six', (name) => {
    const w = world(name);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const { unpartnered } = measureThroughRunning(w, LIMIT_DEG);
    const notAtCapital: string[] = [];
    const termini: string[] = [];
    for (const [id, list] of unpartnered) {
      if (byId.get(id)!.administrativeTier === 'capital') termini.push(byId.get(id)!.name);
      else notAtCapital.push(...list);
    }
    expect(notAtCapital).toEqual([]);
    const railCapitals = new Set(
      railOf(w)
        .flatMap((r) => [r.fromSettlementId, r.toSettlementId])
        .filter((id) => byId.get(id)!.administrativeTier === 'capital'),
    ).size;
    expect(termini.length, `termini: ${termini.join(', ')}`).toBeLessThanOrEqual(Math.floor(railCapitals / 6));
  }, 300_000);

  it.each(names)('%s: no rail step outside a summit tunnel is steeper than the ruling gradient', (name) => {
    expect(
      stepsOverRulingGradient(world(name), RAILWAY_ENGINEERING_RULES.rulingGradient, RAILWAY_ENGINEERING_RULES.maxPassElevMeters),
    ).toEqual([]);
  }, 300_000);

  it.each(names)('%s: rail geometry never crosses itself or another route, and no route visits a cell twice', (name) => {
    const w = world(name);
    expect(geometryCrossings(w)).toEqual([]);
    expect(routesRevisitingACell(w)).toEqual([]);
  }, 300_000);
});
