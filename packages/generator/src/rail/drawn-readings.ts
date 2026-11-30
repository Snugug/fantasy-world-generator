// What is read once of each drawn route and kept for the checks.
import { haversineMeters, lonLatToMercatorNormalized } from '../det-geo.js';
import type { Route, WorldState } from '@fantasy-maps/core';

/** Unit tangent of `route` at `stationId` as drawn, pointing away from the station (Mercator). */
export function tangentAt(route: Route, stationId: number): [number, number] {
  const c = route.coordinates;
  const n = c.length / 2;
  const fwd = route.fromSettlementId === stationId;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return lonLatToMercatorNormalized(c[2 * i]!, c[2 * i + 1]!);
  };
  const [x0, y0] = at(0);
  for (let k = 1; k < n; k++) {
    const [x, y] = at(k);
    const len = Math.sqrt((x - x0) ** 2 + (y - y0) ** 2);
    if (len > 1e-9) return [(x - x0) / len, (y - y0) / len];
  }
  return [0, 0];
}

export interface Track {
  route: Route;
  tangent: [number, number];
  /** The station at the route's other end. */
  to: number;
  /** Length of the route as drawn, km. */
  km: number;
  /** Index of the state "arrived at `to` over this route" (one per `to` and route id). */
  slot: number;
  /** The tracks at `to`. */
  next: Track[];
  /** The tangent this route has at `to`. */
  inTangent: [number, number];
}

/**
 * What the readings below work out about routes and settlements that does not change while both stay
 * as they are, kept from one reading to the next. Whoever makes one must drop it before any route's
 * coordinates or any settlement's place changes (the planner makes one for the plans of one network).
 */
export interface DrawnReadings {
  /** Metres along a route's coordinates, by the coordinates. */
  meters: WeakMap<object, number>;
  /** Kilometres along a route's coordinates, summed piece by piece in km, by the coordinates. */
  kmByPiece: WeakMap<object, number>;
  /** A route's tangents at its two ends (from end, to end), by the coordinates. */
  tangents: WeakMap<object, [[number, number], [number, number]]>;
  /** Straight kilometres between two settlements, by `a * 2^26 + b` (whole ids from 0 to under 2^26; others are not kept). */
  straightKm: Map<number, number>;
  /** The settlements by id. */
  byId: Map<number, WorldState['settlements'][number]> | null;
}

export function createDrawnReadings(): DrawnReadings {
  return { meters: new WeakMap(), kmByPiece: new WeakMap(), tangents: new WeakMap(), straightKm: new Map(), byId: null };
}

export function settlementsById(state: WorldState, kept?: DrawnReadings): Map<number, WorldState['settlements'][number]> {
  if (!kept) return new Map(state.settlements.map((s) => [s.id, s]));
  return (kept.byId ??= new Map(state.settlements.map((s) => [s.id, s])));
}

/** Metres along `r`'s coordinates. */
export function coordinateMeters(r: Route, R: number, kept?: DrawnReadings): number {
  const c = r.coordinates;
  if (kept) {
    const had = kept.meters.get(c);
    if (had !== undefined) return had;
  }
  let m = 0;
  for (let i = 2; i < c.length; i += 2) m += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, R);
  kept?.meters.set(c, m);
  return m;
}

export interface FarRoundLimits {
  neighbourKm: number;
  neighbourDetour: number;
  farKm: number;
  farDetour: number;
  /** A train runs straight on through a station within this, degrees (the drawn-line limit). */
  throughDeg: number;
  majorPopulation: number;
}
