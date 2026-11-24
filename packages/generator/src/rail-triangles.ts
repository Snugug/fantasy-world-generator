import type { Route, WorldState } from '@fantasy-maps/core';
import { detAcos, detAsin, detAtan2, detCos, detSin } from './det-math.js';
import { isDryLandCell } from './road-graph.js';
import { findNearestCell } from './voronoi-geom.js';

/**
 * Triangles at junctions (owner ruling 2026-11-19): where two lines meet at a station at a wide
 * angle, a train from one cannot run onto the other without reversing, and the station's junction
 * curve serves only one direction. A railway lays a short chord between the two lines a few km out,
 * drawn like the junction curve, so trains run between them without calling at the junction.
 *
 * A chord is laid at a three-way junction (a branch meeting a through line; one chord per station)
 * between two of its lines when:
 *  - no train can run through from one to the other there (the drawn track leaves the station on
 *    the same side for both), and
 *  - the lines themselves part at JUNCTION_TRIANGLE_RULES.minMeetDeg or more (narrower, and the
 *    chord would be a hairpin), and
 *  - the stations beyond are not joined by a stretch of their own already (a triangle exists),
 *  - at least one of them is not a dead end (a chord between two branch ends runs nowhere on), and
 *  - the station is not an interchange: at a capital or other major place the lines meet in the
 *    station and passengers change there (owner review 2026-11-19, Dahlia).
 *
 * Each chord is a rail stretch between the stations beyond the junction: along the first line's
 * track to the chord, round the chord, and along the second line's track on. It shares the track
 * of both lines outside the chord, as trains on a triangle do.
 */
export const JUNCTION_TRIANGLE_RULES = {
  /** Lines meeting at a station at this angle or wider get a chord between them. */
  minMeetDeg: 45,
  /** How far out from the station the chord may leave each line, km, nearest first (the junction curve's scale). */
  chordKmTries: [6, 9, 12, 16, 20],
  /** A chord leaves a line no further out than this share of the line's stretch. */
  maxShareOfStretch: 0.3,
  /** Through running: the drawn track at the station turns at most 60° (as rail-services). */
  throughMinDeg: 120,
  /** Running on at a junction: tracks facing each other 3 km out turn at most this (as rail-services). */
  runOnMaxTurnDeg: 90,
} as const;

interface Leg {
  route: Route;
  station: number;
  far: number;
  /** Points of the route from this station outward, in km about the station, and lon/lat. */
  km: Array<[number, number]>;
  ll: Array<[number, number]>;
  /** Cumulative km along `km`. */
  along: number[];
  /** Index into the route's points of point k of `ll`. */
  index: (k: number) => number;
}

export function junctionTriangleChords(
  state: WorldState,
  railRoutes: readonly Route[],
  startId: number,
  /** A station passengers change trains at (a capital or other major place): no chord bypasses it. */
  isInterchange: (settlementId: number) => boolean,
  /** The planner's detour rules: a chord may not make two stations a train links far round. */
  limits: DetourLimits,
): Route[] {
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const joined = new Set<string>();
  const key = (a: number, b: number): string => `${Math.min(a, b)}:${Math.max(a, b)}`;
  for (const r of railRoutes) joined.add(key(r.fromSettlementId, r.toSettlementId));

  const legsAt = new Map<number, Leg[]>();
  for (const r of railRoutes) {
    for (const st of [r.fromSettlementId, r.toSettlementId]) {
      const s = byId.get(st);
      if (!s || r.fromSettlementId === r.toSettlementId) continue;
      const n = r.coordinates.length / 2;
      const d0 = (r.coordinates[0]! - s.lon) ** 2 + (r.coordinates[1]! - s.lat) ** 2;
      const d1 = (r.coordinates[2 * n - 2]! - s.lon) ** 2 + (r.coordinates[2 * n - 1]! - s.lat) ** 2;
      const fwd = d0 <= d1;
      const index = (k: number): number => (fwd ? k : n - 1 - k);
      const cos = detCos((s.lat * Math.PI) / 180);
      const R = state.meta.planetRadiusMeters / 1000;
      // Measured from where the track meets the station (the line may run through the town off its centre).
      const lon0 = r.coordinates[2 * index(0)]!;
      const lat0 = r.coordinates[2 * index(0) + 1]!;
      const ll: Array<[number, number]> = [];
      const km: Array<[number, number]> = [];
      const along: number[] = [];
      for (let k = 0; k < n; k++) {
        const i = index(k);
        const lon = r.coordinates[2 * i]!;
        const lat = r.coordinates[2 * i + 1]!;
        ll.push([lon, lat]);
        km.push([(((lon - lon0) * Math.PI) / 180) * R * cos, (((lat - lat0) * Math.PI) / 180) * R]);
        along.push(k === 0 ? 0 : along[k - 1]! + Math.hypot(km[k]![0] - km[k - 1]![0], km[k]![1] - km[k - 1]![1]));
      }
      const far = st === r.fromSettlementId ? r.toSettlementId : r.fromSettlementId;
      (legsAt.get(st) ?? legsAt.set(st, []).get(st)!).push({ route: r, station: st, far, km, ll, along, index });
    }
  }

  const pointAt = (leg: Leg, d: number): [number, number] => {
    for (let k = 1; k < leg.km.length; k++) {
      if (leg.along[k]! >= d) {
        const t = (d - leg.along[k - 1]!) / Math.max(1e-9, leg.along[k]! - leg.along[k - 1]!);
        return [leg.km[k - 1]![0] + (leg.km[k]![0] - leg.km[k - 1]![0]) * t, leg.km[k - 1]![1] + (leg.km[k]![1] - leg.km[k - 1]![1]) * t];
      }
    }
    return leg.km[leg.km.length - 1]!;
  };
  const heading = (leg: Leg, d: number): number => {
    const p = pointAt(leg, d);
    return detAtan2(p[1], p[0]);
  };
  const meetDeg = (a: number, b: number): number => {
    let d = Math.abs(a - b) * (180 / Math.PI);
    d %= 360;
    return d > 180 ? 360 - d : d;
  };

  // Every other drawn rail segment, for the no-crossing check.
  // Every drawn rail segment (route, index of its first point), and the chords as they are laid.
  const segs: Array<[number, number, number, number, Route | null, number]> = [];
  for (const r of railRoutes) for (let k = 0; k + 3 < r.coordinates.length; k += 2) segs.push([r.coordinates[k]!, r.coordinates[k + 1]!, r.coordinates[k + 2]!, r.coordinates[k + 3]!, r, k / 2]);
  const crosses = (p: [number, number], q: [number, number], own: ReadonlyMap<Route, ReadonlySet<number>>): boolean => {
    const d = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    for (const [x1, y1, x2, y2, r, i] of segs) {
      if (r && own.get(r)?.has(i)) continue;
      if (d(p[0], p[1], q[0], q[1], x1, y1) * d(p[0], p[1], q[0], q[1], x2, y2) < 0 && d(x1, y1, x2, y2, p[0], p[1]) * d(x1, y1, x2, y2, q[0], q[1]) < 0) return true;
    }
    return false;
  };

  const chords: Route[] = [];
  let nextId = startId;
  const breaches = detourBreaches(state, railRoutes, isInterchange, limits);
  for (const station of [...legsAt.keys()].sort((x, y) => x - y)) {
    const legs = legsAt.get(station)!;
    // A triangle is a three-way junction's: a branch meeting a through line, one chord at most.
    if (legs.length !== 3 || isInterchange(station)) continue;
    let laidHere = false;
    const s = byId.get(station)!;
    const cos = detCos((s.lat * Math.PI) / 180);
    const R = state.meta.planetRadiusMeters / 1000;
    const [olon, olat] = legs[0]!.ll[0]!;
    const toLonLat = (p: [number, number]): [number, number] => [olon + (p[0] / (R * cos)) * (180 / Math.PI), olat + (p[1] / R) * (180 / Math.PI)];
    // The lines' meeting as the map shows it: the bearings to the stations at their far ends (the
    // track near a station can leave along the station's axis and swing round further out).
    const bearing = (leg: Leg): [number, number] => {
      const f = byId.get(leg.far)!;
      const v: [number, number] = [(f.lon - s.lon) * cos, f.lat - s.lat];
      const l = Math.hypot(v[0], v[1]) || 1;
      return [v[0] / l, v[1] / l];
    };
    const meetAt = (a: Leg, b: Leg): number => {
      const x = bearing(a);
      const y = bearing(b);
      return detAcos(Math.max(-1, Math.min(1, x[0] * y[0] + x[1] * y[1]))) * (180 / Math.PI);
    };
    // Where two pairs qualify, the chord goes to the lines meeting nearest a right angle (owner,
    // 2026-11-19: a small triangle where lines come in at almost 90°; Pukhov towards Puts).
    const order: Array<[number, number]> = [];
    for (let i = 0; i < legs.length; i++) for (let j = i + 1; j < legs.length; j++) order.push([i, j]);
    order.sort((p, q) => Math.abs(meetAt(legs[p[0]]!, legs[p[1]]!) - 90) - Math.abs(meetAt(legs[q[0]]!, legs[q[1]]!) - 90) || p[0] - q[0] || p[1] - q[1]);
    for (const [i, j] of order) {
      {
        const a = legs[i]!;
        const b = legs[j]!;
        if (laidHere || a.far === b.far || joined.has(key(a.far, b.far))) continue;
        // A chord between two dead-end branches carries no train on past either end: none.
        if ((legsAt.get(a.far)?.length ?? 0) <= 1 && (legsAt.get(b.far)?.length ?? 0) <= 1) continue;
        // Through running already: the drawn track runs on at the station (as the services read it).
        if (meetDeg(heading(a, 0.5), heading(b, 0.5)) >= JUNCTION_TRIANGLE_RULES.throughMinDeg) continue;
        if (meetAt(a, b) < JUNCTION_TRIANGLE_RULES.minMeetDeg) continue;
        // A Y, not a T: both lines run straight on into the station's third line (as the services
        // read a junction, 15 km out), so trains from each carry on there and a passenger between
        // them changes at the station (owner, 2026-11-20, Chenyanlun: "they should transfer at
        // Chen" to the Qing line; a chord there turned hard and skipped the station).
        const third = legs[3 - i - j]!;
        // Read as the services read running on: the tracks carry straight on at the station (within
        // 60°) and face on to each other 3 km out (within a 90° junction turn). One test for both, so
        // a chord is never laid beside a way on the trains already take (owner, 2026-11-21: Abilley's
        // trains end at Chaoxian or run on there; no "harsh 90 degree turn" round it to Jing).
        const runsInto = (x: Leg): boolean =>
          meetDeg(heading(x, 0.5), heading(third, 0.5)) >= JUNCTION_TRIANGLE_RULES.throughMinDeg &&
          meetDeg(heading(x, 3), heading(third, 3)) >= 180 - JUNCTION_TRIANGLE_RULES.runOnMaxTurnDeg;
        if (runsInto(a) && runsInto(b)) continue;
        // The chord leaves each line tangentially, a few km out (further where the lines still run
        // together), and turns from one onto the other through the corner their tangents make: a
        // curve in the wedge between them that crosses no track, theirs included.
        let found: { ka: number; kb: number; curveLL: Array<[number, number]> } | null = null;
        for (const d of JUNCTION_TRIANGLE_RULES.chordKmTries) {
          if (d > JUNCTION_TRIANGLE_RULES.maxShareOfStretch * Math.min(a.along[a.along.length - 1]!, b.along[b.along.length - 1]!)) break;
          const ka = a.along.findIndex((x) => x >= d);
          const kb = b.along.findIndex((x) => x >= d);
          if (ka <= 0 || kb <= 0 || ka + 1 >= a.km.length || kb + 1 >= b.km.length) continue;
          const P = a.km[ka]!;
          const Q = b.km[kb]!;
          const unit = (v: [number, number]): [number, number] => {
            const l = Math.hypot(v[0], v[1]) || 1;
            return [v[0] / l, v[1] / l];
          };
          // Outward tangents of each line where the chord meets it.
          const ta = unit([a.km[ka + 1]![0] - a.km[ka - 1]![0], a.km[ka + 1]![1] - a.km[ka - 1]![1]]);
          const tb = unit([b.km[kb + 1]![0] - b.km[kb - 1]![0], b.km[kb + 1]![1] - b.km[kb - 1]![1]]);
          // The tracks themselves must part at minMeetDeg where the chord leaves them: narrower, and
          // the chord is a hairpin however the far stations lie (Chenyanlun: stations 60° apart, the
          // tracks 40°, a 140° chord). Further out, where they part wider, it may be laid.
          if (meetDeg(detAtan2(ta[1], ta[0]), detAtan2(tb[1], tb[0])) < JUNCTION_TRIANGLE_RULES.minMeetDeg) continue;
          // C = P - s·ta = Q - t·tb with s, t > 0: the corner the curve turns through.
          const det = -ta[0] * tb[1] + ta[1] * tb[0];
          if (Math.abs(det) < 1e-6) continue;
          const rx = Q[0] - P[0];
          const ry = Q[1] - P[1];
          const sP = (rx * tb[1] - ry * tb[0]) / det;
          const tQ = (ta[1] * rx - ta[0] * ry) / det;
          if (!(sP > 0 && tQ > 0 && sP < 2 * d && tQ < 2 * d)) continue;
          const C: [number, number] = [P[0] - sP * ta[0], P[1] - sP * ta[1]];
          const curve: Array<[number, number]> = [];
          // Fine enough that no piece of the curve turns more than a few degrees (a corner is no curve).
          const steps = 64;
          for (let t = 1; t < steps; t++) {
            const u = t / steps;
            curve.push([(1 - u) ** 2 * P[0] + 2 * (1 - u) * u * C[0] + u * u * Q[0], (1 - u) ** 2 * P[1] + 2 * (1 - u) * u * C[1] + u * u * Q[1]]);
          }
          const curveLL = curve.map(toLonLat);
          let ok = true;
          let prevCell = s.cellId;
          for (const [lon, lat] of curveLL) {
            const c = findNearestCell(state.mesh, lon, lat, prevCell);
            if (!isDryLandCell(state, c)) {
              ok = false;
              break;
            }
            prevCell = c;
          }
          // Across no track: only the two segments of each line the chord leaves from are its own.
          const own = new Map<Route, Set<number>>([
            [a.route, new Set([a.index(ka) - 1, a.index(ka)])],
            [b.route, new Set([b.index(kb) - 1, b.index(kb)])],
          ]);
          const path: Array<[number, number]> = [a.ll[ka]!, ...curveLL, b.ll[kb]!];
          for (let k = 0; ok && k + 1 < path.length; k++) if (crosses(path[k]!, path[k + 1]!, own)) ok = false;
          if (ok) {
            found = { ka, kb, curveLL };
            break;
          }
        }
        if (!found) continue;
        const { ka, kb, curveLL } = found;
        for (let k = 0; k + 1 < curveLL.length; k++) segs.push([curveLL[k]![0], curveLL[k]![1], curveLL[k + 1]![0], curveLL[k + 1]![1], null, -1]);

        // The stretch: far end of a, along a to the chord, round it, along b to its far end.
        const pts: Array<[number, number]> = [];
        for (let k = a.ll.length - 1; k >= ka; k--) pts.push(a.ll[k]!);
        pts.push(...curveLL);
        for (let k = kb; k < b.ll.length; k++) pts.push(b.ll[k]!);
        const coordinates = new Float32Array(pts.length * 2);
        pts.forEach(([lon, lat], k) => {
          coordinates[2 * k] = lon;
          coordinates[2 * k + 1] = lat;
        });
        // Tunnels of each line on the part the chord's stretch keeps, renumbered to its points.
        const tunnelSpans: Array<[number, number]> = [];
        const legSpan = (leg: Leg, [lo, hi]: readonly [number, number]): [number, number] =>
          leg.index(0) === 0 ? [lo, hi] : [leg.ll.length - 1 - hi, leg.ll.length - 1 - lo];
        const na = a.ll.length;
        for (const span of a.route.tunnelSpans ?? []) {
          const [kLo, kHi] = legSpan(a, span);
          if (kHi <= ka) continue;
          tunnelSpans.push([na - 1 - kHi, na - 1 - Math.max(kLo, ka)]);
        }
        const offsetB = na - ka + curveLL.length;
        for (const span of b.route.tunnelSpans ?? []) {
          const [kLo, kHi] = legSpan(b, span);
          if (kHi <= kb) continue;
          tunnelSpans.push([offsetB + Math.max(kLo, kb) - kb, offsetB + kHi - kb]);
        }
        tunnelSpans.sort((x, y) => x[0] - y[0]);
        const cellsA = a.route.fromSettlementId === a.far ? [...a.route.cellPath] : [...a.route.cellPath].reverse();
        const cellsB = b.route.fromSettlementId === station ? [...b.route.cellPath] : [...b.route.cellPath].reverse();
        const chord: Route = {
          id: nextId,
          medium: 'rail',
          surface: null,
          cellPath: Uint32Array.from([...cellsA, ...cellsB.slice(1)]),
          coordinates,
          ...(tunnelSpans.length > 0 ? { tunnelSpans } : {}),
          // Its own track is the chord; on either side it runs on the two lines' track.
          sharedSpans: [
            [0, na - 1 - ka],
            [offsetB, pts.length - 1],
          ],
          fromSettlementId: a.far,
          toSettlementId: b.far,
          traffic: {
            trade: Math.min(a.route.traffic.trade, b.route.traffic.trade),
            administrative: Math.min(a.route.traffic.administrative, b.route.traffic.administrative),
            pilgrimage: a.route.traffic.pilgrimage,
            military: a.route.traffic.military,
          },
          pinned: false,
        };
        // Through running onto the other line must not link stations far round that were not before.
        const after = detourBreaches(state, [...railRoutes, ...chords, chord], isInterchange, limits);
        if ([...after].some((k) => !breaches.has(k))) continue;
        chords.push(chord);
        nextId++;
        joined.add(key(a.far, b.far));
        laidHere = true;
      }
    }
  }
  return chords;
}

export interface DetourLimits {
  neighbourKm: number;
  neighbourDetour: number;
  farKm: number;
  farDetour: number;
  /** A train runs straight on through a station when the drawn tracks turn at most this far. */
  throughDeg: number;
}

/**
 * Pairs of stations a train links without reversing that lie further apart by rail than the detour
 * rules allow (under neighbourKm apart: neighbourDetour times; under farKm: farDetour times). Their
 * distance is the shortest run, which may change trains at an interchange or turn at an end station.
 */
export function detourBreaches(state: WorldState, routes: readonly Route[], isInterchange: (id: number) => boolean, L: DetourLimits): Set<string> {
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const R = state.meta.planetRadiusMeters / 1000;
  const lenKm = new Map<Route, number>();
  const tangent = (r: Route, st: number): [number, number] => {
    const s = byId.get(st)!;
    const c = r.coordinates;
    const n = c.length / 2;
    const fwd = (c[0]! - s.lon) ** 2 + (c[1]! - s.lat) ** 2 <= (c[2 * n - 2]! - s.lon) ** 2 + (c[2 * n - 1]! - s.lat) ** 2;
    const cos = detCos((s.lat * Math.PI) / 180);
    const i0 = fwd ? 0 : n - 1;
    for (let k = 1; k < n; k++) {
      const i = fwd ? k : n - 1 - k;
      const dx = (c[2 * i]! - c[2 * i0]!) * cos;
      const dy = c[2 * i + 1]! - c[2 * i0 + 1]!;
      const l = Math.hypot(dx, dy);
      if (l > 1e-9) return [dx / l, dy / l];
    }
    return [0, 0];
  };
  const legs = new Map<number, Array<{ r: Route; to: number; t: [number, number] }>>();
  for (const r of routes) {
    if (r.fromSettlementId === r.toSettlementId) continue;
    let m = 0;
    for (let k = 0; k + 3 < r.coordinates.length; k += 2) {
      const cos = detCos((r.coordinates[k + 1]! * Math.PI) / 180);
      m += Math.hypot((r.coordinates[k + 2]! - r.coordinates[k]!) * cos, r.coordinates[k + 3]! - r.coordinates[k + 1]!) * (Math.PI / 180) * R;
    }
    lenKm.set(r, m);
    for (const [st, to] of [[r.fromSettlementId, r.toSettlementId], [r.toSettlementId, r.fromSettlementId]] as const) {
      (legs.get(st) ?? legs.set(st, []).get(st)!).push({ r, to, t: tangent(r, st) });
    }
  }
  const cosLimit = detCos(((180 - L.throughDeg) * Math.PI) / 180);
  const through = (a: [number, number], b: [number, number]): boolean => a[0] * b[0] + a[1] * b[1] <= cosLimit;
  const turnsAt = new Set<number>();
  for (const [id, list] of legs) {
    let any = false;
    for (let i = 0; i < list.length && !any; i++) for (let j = i + 1; j < list.length; j++) if (through(list[i]!.t, list[j]!.t)) any = true;
    if (isInterchange(id) || (list.length >= 2 && !any)) turnsAt.add(id);
  }
  const run = (from: number, turns: boolean): Map<number, number> => {
    const best = new Map<number, number>();
    const seen = new Map<Route, Map<number, number>>();
    const heap: Array<[number, number, Route]> = [];
    const push = (km: number, at: number, via: Route): void => {
      const m = seen.get(via) ?? seen.set(via, new Map()).get(via)!;
      if ((m.get(at) ?? Infinity) <= km) return;
      m.set(at, km);
      heap.push([km, at, via]);
    };
    for (const l of legs.get(from) ?? []) push(lenKm.get(l.r)!, l.to, l.r);
    while (heap.length > 0) {
      let k = 0;
      for (let i = 1; i < heap.length; i++) if (heap[i]![0] < heap[k]![0]) k = i;
      const [km, at, via] = heap.splice(k, 1)[0]!;
      if ((seen.get(via)!.get(at) ?? Infinity) < km) continue;
      if (km < (best.get(at) ?? Infinity)) best.set(at, km);
      if (km > L.farKm * L.farDetour * 4) continue;
      const list = legs.get(at) ?? [];
      const inT = list.find((l) => l.r === via)!.t;
      const free = turns && turnsAt.has(at);
      for (const l of list) if (l.r !== via && (free || through(inT, l.t))) push(km + lenKm.get(l.r)!, l.to, l.r);
    }
    return best;
  };
  const out = new Set<string>();
  const ids = [...legs.keys()].sort((x, y) => x - y);
  for (const from of ids) {
    const a = byId.get(from)!;
    const near = ids.filter((to) => to > from && haversineKm(a, byId.get(to)!, R) < L.farKm);
    if (near.length === 0) continue;
    const linked = run(from, false);
    const best = run(from, true);
    for (const to of near) {
      if (!linked.has(to)) continue;
      const d = haversineKm(a, byId.get(to)!, R);
      const m = Math.min(best.get(to) ?? Infinity, linked.get(to)!);
      if ((d < L.neighbourKm && m > L.neighbourDetour * d) || m > L.farDetour * d) out.add(`${from}:${to}`);
    }
  }
  return out;
}

function haversineKm(a: { lon: number; lat: number }, b: { lon: number; lat: number }, R: number): number {
  const toRad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toRad;
  const dLon = (b.lon - a.lon) * toRad;
  const h = detSin(dLat / 2) ** 2 + detCos(a.lat * toRad) * detCos(b.lat * toRad) * detSin(dLon / 2) ** 2;
  return 2 * R * detAsin(Math.min(1, Math.sqrt(h)));
}
