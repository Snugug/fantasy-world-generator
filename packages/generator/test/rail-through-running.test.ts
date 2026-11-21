import { describe, expect, it } from 'vitest';
import type { WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES } from '../src/index.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';
import {
  geometryCrossings,
  measureThroughRunning,
  railOf,
  routesRevisitingACell,
  stepsOverRulingGradientOutsideTunnels,
  drawnGradesOnGround,
  drawnStepsOverRulingGradientOutsideTunnels,
} from './helpers/rail-geometry.js';

/**
 * A rail line is one continuous alignment through its stations (design §10, fix round 2). Measured
 * on route `coordinates`, the geometry the app draws: a station is a vertex of the line like any
 * other, so the tangents of the tracks that continue each other there may turn no more than the
 * open-country limit per vertex. A new line joins the network along an existing track or carries on
 * from the end of one; tracks may meet at any angle only at a capital terminus, at most one capital
 * in six, or at a head-on terminus at a capital where two lines both end (owner ruling, 2026-11-18),
 * at most one capital in six rounded up. The ruling gradient is a limit outside tunnels
 * (`Route.tunnelSpans`).
 */

const LIMIT_DEG = RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg;

/** One generation per world for the whole file (the rail worlds' cache). */
const world = (name: string): WorldState => railWorld(name);

const names = Object.keys(CALIBRATION_WORLDS);

describe('rail: lines run straight through stations', () => {
  // Owner ruling (2026-11-18): a capital where two lines both end is a head-on terminus, a truly
  // separate line and a change of trains, the one exception to the continuous line: allowed only at
  // capitals, at most one capital in six per world, rounded up. Nowhere else may such a station bend.
  it.each(names)('%s: at a station with two tracks the line carries straight on, except at a head-on terminus at a capital, at most one capital in six', (name) => {
    const w = world(name);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const { corners, cornerIds } = measureThroughRunning(w, LIMIT_DEG);
    const headOn = cornerIds.filter((id) => byId.get(id)!.administrativeTier === 'capital');
    expect(corners.filter((_, i) => !headOn.includes(cornerIds[i]!))).toEqual([]);
    const railCapitals = new Set(
      railOf(w)
        .flatMap((r) => [r.fromSettlementId, r.toSettlementId])
        .filter((id) => byId.get(id)!.administrativeTier === 'capital'),
    ).size;
    expect(headOn.length, `head-on termini: ${headOn.map((id) => byId.get(id)!.name).join(', ')}`).toBeLessThanOrEqual(Math.ceil(railCapitals / 6));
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

  it.each(names)('%s: no rail step outside a tunnel is steeper than the ruling gradient', (name) => {
    expect(stepsOverRulingGradientOutsideTunnels(world(name), RAILWAY_ENGINEERING_RULES.rulingGradient)).toEqual([]);
  }, 300_000);

  // Owner, 2026-11-20: grades are what the map shows. Track evens out the ground with cuttings and
  // embankments; 30 m is about the deepest of the age (Olive Mount cutting, 1830, about 25 m).
  it.each(names)('%s: on the ground the map shows, the drawn line climbs no faster than the ruling gradient outside a tunnel, 30 m of earthworks allowed', (name) => {
    expect(drawnGradesOnGround(world(name), RAILWAY_ENGINEERING_RULES.rulingGradient, 30)).toEqual([]);
  }, 900_000);

  // Owner, 2026-11-19: the line as drawn is the railway; it may not climb steeper than the plan allows.
  it.each(names)('%s: the drawn line climbs no step steeper than the ruling gradient outside a tunnel', (name) => {
    expect(drawnStepsOverRulingGradientOutsideTunnels(world(name), RAILWAY_ENGINEERING_RULES.rulingGradient)).toEqual([]);
  }, 300_000);

  // Spec standard "lines do not cross except at stations", on the drawn lines of every rail world
  // (the owner's world included: Task 4+5, the laid line is the track).
  it.each(Object.keys(RAIL_WORLDS))('%s: rail geometry never crosses itself or another route, and no route visits a cell twice', (name) => {
    const w = railWorld(name);
    expect(geometryCrossings(w)).toEqual([]);
    expect(routesRevisitingACell(w)).toEqual([]);
  }, 300_000);
});
