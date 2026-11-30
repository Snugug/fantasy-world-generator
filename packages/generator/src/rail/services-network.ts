import { haversineMeters } from '../det-geo.js';
import { detAcos } from '../det-math.js';
import type { RailServicesArgs } from './services-args.js';
import { leavingDirection, lineMeters } from './services-geometry.js';
import {
  CHORD_RANK_DEG,
  FACING_SIGHT_KM,
  HEADING_SIGHT_KM,
  JUNCTION_RUN_ON_MAX_TURN_DEG,
  SERVICE_LENGTH_RULES,
  type Stretch,
  THROUGH_RUNNING_MAX_TURN_DEG,
} from './services-rules.js';

/** The rail routes services are read from. */
export function servicesStart(args: RailServicesArgs) {
  const { railRoutes, state } = args;
  const R = state.meta.planetRadiusMeters;
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const stretches: Stretch[] = [];
  for (const r of railRoutes) {
    if (r.fromSettlementId === r.toSettlementId || r.coordinates.length < 4) continue;
    if (!byId.has(r.fromSettlementId) || !byId.has(r.toSettlementId)) continue;
    stretches.push({ route: r, a: r.fromSettlementId, b: r.toSettlementId, km: (r.lengthMeters ?? lineMeters(r.coordinates, R)) / 1000 });
  }
  return { R, byId, stretches };
}

export type ServicesStart = ReturnType<typeof servicesStart>;

/** The network as stretches between stations, and which stretches a train can run through from one to the next. */
export function servicesNetwork(args: RailServicesArgs, startPart: ServicesStart) {
  const { ports } = args;
  const { R, byId, stretches } = startPart;
  const otherEnd = (i: number, v: number): number => (stretches[i]!.a === v ? stretches[i]!.b : stretches[i]!.a);
  // ---- The tracks at each station: the way each leaves, as drawn and some way out.
  const legsAt = new Map<number, Array<{ s: number; dir: [number, number]; far: [number, number]; facing: [number, number] }>>();
  for (let i = 0; i < stretches.length; i++) {
    const st = stretches[i]!;
    for (const at of [st.a, st.b]) {
      const s = byId.get(at)!;
      (legsAt.get(at) ?? legsAt.set(at, []).get(at)!).push({
        s: i,
        dir: leavingDirection(st.route.coordinates, s.lon, s.lat, 0.5),
        far: leavingDirection(st.route.coordinates, s.lon, s.lat, HEADING_SIGHT_KM),
        facing: leavingDirection(st.route.coordinates, s.lon, s.lat, FACING_SIGHT_KM),
      });
    }
  }
  /** Degrees a line turns carrying on from track `e` into track `f` at `v` as the eye reads it (headings some way out; 0 = straight on). */
  const turnDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const le = legs.find((l) => l.s === e)!;
    const lf = legs.find((l) => l.s === f)!;
    const [x, y] = [le.far, lf.far];
    return 180 - detAcos(Math.max(-1, Math.min(1, x[0] * y[0] + x[1] * y[1]))) * (180 / Math.PI);
  };
  /** A triangle's chord: it runs on other lines' track at both ends (a branch through a junction in open country shares one end only). */
  const isChord = (s: number): boolean => {
    const r = stretches[s]!.route;
    const spans = r.sharedSpans ?? [];
    const last = r.coordinates.length / 2 - 1;
    return spans.some(([a, b]) => Math.min(a, b) === 0) && spans.some(([a, b]) => Math.max(a, b) === last);
  };
  /** Degrees the drawn track turns from `e` into `f` at `v`, as it leaves the station. */
  const trackDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const a = legs.find((l) => l.s === e)!.dir;
    const b = legs.find((l) => l.s === f)!.dir;
    return 180 - detAcos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * (180 / Math.PI);
  };
  // A line carries on only where the track does (owner, 2026-11-19: trains reverse at the end of a
  // line, never in its middle) and, at a junction, where the line runs on as the eye reads it. At a
  // station with two tracks the line goes the one way the track goes; a bend too tight there ends
  // it only where both parts are lines of their own (step 4b).
  /** Degrees a train turns from track `e` into track `f` at `v`, on the ways the tracks face past the throat. */
  const facingDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const a = legs.find((l) => l.s === e)!.facing;
    const b = legs.find((l) => l.s === f)!.facing;
    return 180 - detAcos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * (180 / Math.PI);
  };
  const runsOn = (v: number, e: number, f: number): boolean =>
    e !== f && trackDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG && (legsAt.get(v)!.length < 3 || facingDeg(v, e, f) <= JUNCTION_RUN_ON_MAX_TURN_DEG);
  /** An end station: no two of its tracks carry on into each other (trains reverse there). */
  const isEndStation = (v: number): boolean => {
    const legs = legsAt.get(v)!;
    for (const x of legs) for (const y of legs) if (x.s < y.s && runsOn(v, x.s, y.s)) return false;
    return true;
  };
  const stationIds = [...legsAt.keys()].sort((x, y) => x - y);
  /** Whether stretches meet at stations `x` and `y`. */
  const joined = (x: number, y: number): boolean => legsAt.get(x)!.some((l) => otherEnd(l.s, x) === y);
  /**
   * Whether direct track `f` out of `v` runs into its triangle's junction (a chord out of `v` passes
   * it) where a line from `f` could only end: no way on there at all.
   */
  const deadEndsBesideChord = (v: number, f: number): boolean => {
    if (isChord(f)) return false;
    const j = otherEnd(f, v);
    if (!legsAt.get(v)!.some((l) => isChord(l.s) && joined(j, otherEnd(l.s, v)))) return false;
    // Lines share track (standing owner rule; spec 2026-11-20): a way on that a straighter line also
    // takes is still a way on, so the line runs through its junction rather than round the chord.
    return !legsAt.get(j)!.some((l) => l.s !== f && runsOn(j, f, l.s));
  };
  /** Chord `c` out of `v` is the way on: the direct track beside it dead-ends at the junction. */
  const chordIsWayOn = (v: number, c: number): boolean =>
    isChord(c) && legsAt.get(v)!.some((l) => deadEndsBesideChord(v, l.s) && joined(otherEnd(l.s, v), otherEnd(c, v)));
  // Hubs, where a line too long is best cut: junctions, end stations, capitals and the biggest
  // towns (about √n of them), and ports.
  const popOf = (id: number): number => Math.max(1, byId.get(id)!.population);
  const pops = stationIds.map(popOf).sort((x, y) => y - x);
  const cityPop = pops[Math.min(pops.length - 1, Math.max(0, Math.round(Math.sqrt(pops.length)) - 1))]!;
  const hubs = new Set(
    stationIds.filter((id) => legsAt.get(id)!.length !== 2 || isEndStation(id) || byId.get(id)!.administrativeTier === 'capital' || popOf(id) >= cityPop || ports.has(id)),
  );
  // Each piece of network: its stations and its span, for the caps (R15).
  const piece = new Map<number, number>();
  for (const id of stationIds) {
    if (piece.has(id)) continue;
    const stack = [id];
    piece.set(id, id);
    while (stack.length > 0) {
      const v = stack.pop()!;
      for (const l of legsAt.get(v)!) {
        const u = otherEnd(l.s, v);
        if (!piece.has(u)) piece.set(u, id), stack.push(u);
      }
    }
  }
  const pieceStations = new Map<number, number>();
  const pieceSpan = new Map<number, number>();
  for (const id of stationIds) pieceStations.set(piece.get(id)!, (pieceStations.get(piece.get(id)!) ?? 0) + 1);
  for (const a of stationIds)
    for (const b of stationIds) {
      if (b <= a || piece.get(a) !== piece.get(b)) continue;
      const sa = byId.get(a)!;
      const sb = byId.get(b)!;
      const p = piece.get(a)!;
      pieceSpan.set(p, Math.max(pieceSpan.get(p) ?? 0, haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, R) / 1000));
    }
  /** R15: a service calls at no more than 2√n of its piece's n stations (never more than 20, never capped below the minimum), within 40% of its span. */
  const capsAt = (id: number): { stations: number; km: number } => {
    const p = piece.get(id)!;
    return {
      stations: Math.max(SERVICE_LENGTH_RULES.minStations, Math.min(SERVICE_LENGTH_RULES.maxStations, Math.round(2 * Math.sqrt(pieceStations.get(p)!)))),
      km: Math.max(SERVICE_LENGTH_RULES.maxShareOfSpan * (pieceSpan.get(p) ?? 0), 0),
    };
  };
  // ---- 1. Pairings: partner[2s + end] is the stretch stretch s carries on into at its a (0) or b (1) end.
  const partner = new Int32Array(stretches.length * 2).fill(-1);
  const slot = (s: number, v: number): number => 2 * s + (stretches[s]!.a === v ? 0 : 1);
  const pair = (v: number, e: number, f: number): void => {
    partner[slot(e, v)] = f;
    partner[slot(f, v)] = e;
  };
  const unpair = (v: number, e: number): number => {
    const f = partner[slot(e, v)]!;
    if (f >= 0) partner[slot(f, v)] = -1;
    partner[slot(e, v)] = -1;
    return f;
  };
  for (const v of stationIds) {
    const legs = legsAt.get(v)!;
    const pairs: Array<[number, number, number]> = [];
    // A triangle's chord is the secondary way (R2): it loses a near tie with the direct track — but
    // where the direct track runs into its triangle's junction and the line could only end there,
    // the chord is the way on, and the direct track loses the tie (owner, 2026-11-20: the Elen line
    // ended at Amana beside the idle chord on to Aniquet; the Abilley line at Chaoxian beside the
    // chord to Jing).
    const handicap = (x: number): number => (deadEndsBesideChord(v, x) || (isChord(x) && !chordIsWayOn(v, x)) ? CHORD_RANK_DEG : 0);
    const rank = (e: number, f: number): number => turnDeg(v, e, f) + Math.max(handicap(e), handicap(f));
    // Within the turn limit on the line's heading some way out too, not only at the station (owner,
    // 2026-11-23: Ederva–Yanovgorskol–Pukhov, a right angle, "has a perfectly good stopping place at Yanov").
    for (const x of legs) for (const y of legs) if (x.s < y.s && runsOn(v, x.s, y.s) && turnDeg(v, x.s, y.s) <= THROUGH_RUNNING_MAX_TURN_DEG) pairs.push([rank(x.s, y.s), x.s, y.s]);
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    // The pairing that carries the most lines on through the station, then the straightest (a
    // crossing pairs both its lines: owner, 2026-11-19, Bixian; the straightest pair first would
    // leave the other two ends with nothing).
    let best: Array<[number, number, number]> = [];
    let bestTurn = Infinity;
    const search = (k: number, used: Set<number>, chosen: Array<[number, number, number]>, turn: number): void => {
      if (chosen.length > best.length || (chosen.length === best.length && turn < bestTurn - 1e-9)) {
        best = chosen.slice();
        bestTurn = turn;
      }
      for (let i = k; i < pairs.length; i++) {
        const [t, e, f] = pairs[i]!;
        if (used.has(e) || used.has(f)) continue;
        used.add(e).add(f);
        chosen.push(pairs[i]!);
        search(i + 1, used, chosen, turn + t);
        chosen.pop();
        used.delete(e);
        used.delete(f);
      }
    };
    if (pairs.length <= 12) search(0, new Set(), [], 0);
    else best = pairs.filter((p, i) => pairs.slice(0, i).every((q) => q[1] !== p[1] && q[2] !== p[2] && q[1] !== p[2] && q[2] !== p[1]));
    for (const [, e, f] of best) pair(v, e, f);
  }
  return {
    capsAt, chordIsWayOn, deadEndsBesideChord, hubs, isChord, legsAt, otherEnd, pair, partner, popOf, runsOn, slot, trackDeg, turnDeg,
    unpair,
  };
}

export type ServicesNetwork = ReturnType<typeof servicesNetwork>;
