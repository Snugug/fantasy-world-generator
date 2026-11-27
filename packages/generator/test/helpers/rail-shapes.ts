import { readFileSync } from 'node:fs';
import { haversineMeters, type WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES } from '../../src/index.js';
import { junctionTrackDensity, linesStoppingShort, shortRings, throughRunningDetours } from './rail-geometry.js';

/**
 * The spaghetti measure (rail round 5 fix 2). It was chosen against labelled examples, the
 * fixtures in test/fixtures/rail-shapes: rail cut from earlier rounds that the owner rejected
 * (bad) and clean junctions, a crossing and a whole network (good). A shape is spaghetti when any
 * of these holds:
 * - local density: within 80 km of a station the track drawn is more than 1.5 times what the disc
 *   needs (the stations' spanning tree along the lines, plus one radius per track at the centre);
 * - a ring of the network shorter than 250 km of track;
 * - a line that wanders back: two stations a train links without reversing that are under 150 km
 *   apart and more than twice that apart along the run, or under 220 km apart and more than three
 *   times (a U or a lattice);
 * - a line that stops short: it ends heading within 40 degrees of a station under 220 km ahead that
 *   is more than three times that far by rail (round 5's lattice: dead-end lines pointing at lines
 *   they never meet; owner 2026-11-19, still spaghetti).
 * Round 5 fix 2 weighed those two detours for every pair of stations. Owner ruling 2026-11-19: that
 * came from the road standard and outlaws normal branching. The tips of two branches are near by road
 * and far by rail, and a train links them only by reversing at the junction (New Jersey's Ridgewood
 * and Westwood); the road serves them, so such pairs are not weighed.
 */
export const RAIL_SHAPE_LIMITS = {
  densityKm: 80,
  density: 1.5,
  minRingKm: 250,
  neighbourKm: 150,
  neighbourDetour: 2,
  farKm: 220,
  farDetour: 3,
  /** 40: the least that finds bad-r5's Suvara end (38° off Ornaia) with headings read north up (2026-11-27). */
  stopShortConeDeg: 40,
} as const;

/** Every spaghetti defect of the rail in `w`, each named by its measure; `focus` picks the stations weighed. */
export function railShapeDefects(w: WorldState, focus?: (stationId: number) => boolean): string[] {
  const L = RAIL_SHAPE_LIMITS;
  return [
    ...junctionTrackDensity(w, L.densityKm, L.density, focus).map((d) => `density: ${d}`),
    ...shortRings(w, L.minRingKm, focus).map((d) => `short ring: ${d}`),
    ...throughRunningDetours(w, L.neighbourKm, L.neighbourDetour, RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg, focus).map((d) => `neighbour detour: ${d}`),
    ...throughRunningDetours(w, L.farKm, L.farDetour, RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg, focus).map((d) => `far round: ${d}`),
    ...linesStoppingShort(w, L.farKm, L.farDetour, L.stopShortConeDeg, focus).map((d) => `stops short: ${d}`),
  ];
}

export interface RailShapeFixture {
  file: string;
  label: string;
  verdict: 'good' | 'bad';
  why: string;
  world: WorldState;
  /** Stations weighed: those near the fixture's focus and away from what it excludes (a cut-out is whole only near its middle). */
  focus: (stationId: number) => boolean;
}

interface Near {
  centres: string[];
  km: number;
}

/** A rail-shape fixture as a world with only its rail, settlements and planet radius. */
export function loadRailShape(path: string): RailShapeFixture {
  const fx = JSON.parse(readFileSync(path, 'utf8')) as {
    label: string;
    verdict: 'good' | 'bad';
    why: string;
    planetRadiusMeters: number;
    focus?: Near;
    exclude?: Near;
    settlements: WorldState['settlements'];
    routes: Array<{ id: number; fromSettlementId: number; toSettlementId: number; lengthMeters: number; coordinates: number[] }>;
  };
  const world = {
    meta: { planetRadiusMeters: fx.planetRadiusMeters },
    settlements: fx.settlements,
    routes: fx.routes.map((r) => ({ ...r, medium: 'rail', coordinates: Float32Array.from(r.coordinates), cellPath: new Uint32Array(0) })),
  } as unknown as WorldState;
  const byId = new Map(fx.settlements.map((s) => [s.id, s]));
  const centresOf = (near: Near): Array<{ lon: number; lat: number }> =>
    near.centres.map((n) => {
      const s = fx.settlements.find((x) => x.name === n);
      if (!s) throw new Error(`${path}: no station ${n}`);
      return s;
    });
  const km = (id: number, c: { lon: number; lat: number }): number => {
    const s = byId.get(id)!;
    return haversineMeters(s.lon, s.lat, c.lon, c.lat, fx.planetRadiusMeters) / 1000;
  };
  const inside = fx.focus ? centresOf(fx.focus) : null;
  const outside = fx.exclude ? centresOf(fx.exclude) : null;
  const focus = (id: number): boolean =>
    (!inside || inside.some((c) => km(id, c) <= fx.focus!.km)) && (!outside || outside.every((c) => km(id, c) > fx.exclude!.km));
  return { file: path, label: fx.label, verdict: fx.verdict, why: fx.why, world, focus };
}
