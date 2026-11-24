import { describe, expect, it } from 'vitest';
import { railOf, windingStretches } from './helpers/rail-geometry.js';
import { bowKm, groundCostMeters, plannedStraight, straightLineIsOpen } from './helpers/transit.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';
import { ownerApproved } from './helpers/owner-approved.js';
import { railPlanReportFor } from '../src/rail.js';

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
/** The default railway age: one network first (owner ruling 2026-11-19). */
const MATURITIES = [0.5];

/**
 * Rail runs straight (owner, 2026-11-19: "Rail lines in the real world run in straight lines to
 * maintain speed"; arcs are a defect). Where the straight line between two stations is open ground,
 * the drawn line keeps within this of it: the larger of 3 km, room for the curve onto a station's
 * axis, and 4% of the distance (an arc bowed that far turns about 18 degrees end to end). Tuning
 * values, not sourced figures.
 */
const STRAIGHT_BOW = { minKm: 3, share: 0.04 };
/** How much of a stretch at each end is its station throat, left out when its bow is read, km. */
const STATION_THROAT_KM = 10;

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

  it.each(names)('%s: a stretch whose straight line is open ground is drawn straight, not in an arc', (name) => {
    for (const m of MATURITIES) {
      const w = railWorld(name, m);
      const rail = railOf(w);
      const byId = new Map(w.settlements.map((s) => [s.id, s]));
      const bowed: string[] = [];
      for (const r of rail) {
        // A branch out to its junction or a triangle's chord follows another line's track by design
        // (owner, 2026-11-21: Lyug–Ederva runs out on the Hedelkovara line, then leaves it): it is no
        // straight line between its own two stations.
        if (r.sharedSpans?.length) continue;
        if (!straightLineIsOpen(w, r, rail)) continue;
        // Straightened only where that is no dearer on the ground (owner ruling 2026-11-20): a drawn
        // line that bows round higher or wetter ground than the straight one is the cheaper line.
        const n = r.coordinates.length;
        const straight = [r.coordinates[0]!, r.coordinates[1]!, r.coordinates[n - 2]!, r.coordinates[n - 1]!];
        if (groundCostMeters(w, straight) > groundCostMeters(w, r.coordinates)) continue;
        const a = byId.get(r.fromSettlementId)!;
        const b = byId.get(r.toSettlementId)!;
        const chordKm = Math.hypot((b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180), b.lat - a.lat) * ((Math.PI / 180) * w.meta.planetRadiusMeters) / 1000;
        // Past the station throats: a line leaves each station along its axis and curves onto its way.
        const bow = bowKm(w, r, STATION_THROAT_KM);
        // A stretch the straightening could not pull straight end to end has the rule that held it back
        // in the plan report (dearer on the ground, off a station's axis, beside other track, past a
        // town without calling): a bow for a rule is the ruling, not a defect.
        const held = railPlanReportFor(w)?.notStraight?.[`${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`];
        if (held) continue;
        // The plan has it straight (its cells are the straight line's): a bow within them is where the
        // drawing crosses each cell for the ground, its gates a share of a cell apart (rail-lay.ts).
        if (plannedStraight(w, r)) continue;
        if (bow > Math.max(STRAIGHT_BOW.minKm, STRAIGHT_BOW.share * chordKm)) bowed.push(`${a.name} – ${b.name}: bowed ${bow.toFixed(1)} km off a ${Math.round(chordKm)} km straight line`);
      }
      const { left, stale } = ownerApproved(name, 'bowed', bowed);
      expect(left, `maturity ${m}`).toEqual([]);
      expect(stale, `maturity ${m}: approved, no longer found`).toEqual([]);
    }
  }, 600_000);

});
