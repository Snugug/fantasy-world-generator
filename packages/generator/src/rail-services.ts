import type { RailService, Route, WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detAcos, detAsin, detAtan2, detCos, detSin } from './det-math.js';

/**
 * Train services read off the finished track (reports/Train service planning rules.md; owner
 * rulings 2026-11-19).
 *
 * The network is read as the map reader reads it: as lines, each carrying straight on through its
 * stations, every stretch of track on exactly one line. Growing services out of the busiest track
 * first (rounds before) left the branches as one-stretch fragments, and making each fragment run
 * on to a minimum length stacked service after service on the trunk it joined (four on Jiuquang –
 * Xuzhou) and joined lines that meet at a right angle. So the lines are settled at the junctions
 * first:
 *  1. At every station the tracks are paired: a track carries on into the one nearest straight
 *     ahead, within THROUGH_RUNNING_MAX_TURN_DEG; a track with no such partner ends its line there.
 *     The drawn track must carry on (trains reverse at the end of a line, never in its middle) and,
 *     at a junction, the line's heading some way out too, as the eye reads it: a line meeting
 *     another at about a right angle ends there.
 *  2. A line is a chain of pairings; each is one service.
 *  3. A line shorter than SERVICE_LENGTH_RULES.minStations has the pairing at its end changed, to
 *     the next straightest track within the limit, where that leaves no line shorter overall and
 *     takes that track from no straighter line (owner: no one- or two-stop services).
 *  4. A line longer than the caps (R15) is cut at the hub where it bends most; a line bending more
 *     than the limit at a station with two tracks ends there where both parts keep the minimum.
 *  5. A short line whose end meets the free end of another, the track and the line running on, is
 *     joined to it.
 *  5b. Two short branches are one line through the track between them, where a train runs through
 *     every station on the way without reversing (Kang to Abilley), shortest first.
 *  6. A branch still short runs its trains through onto the line it joins smoothly, the same way,
 *     to the next hub that brings it to the minimum; one meeting at a right or acute angle does not
 *     (owner: services may share track when each is a meaningful line running the same way).
 */

/**
 * R7/R15. The real-world kilometre figures (50–150 km stopping services) assume stations a few km
 * apart; on this map a station is a town, typically ~100 km from the next, so a service is sized in
 * stations and in its share of the network instead: at most 20 calls and 2√n of the n stations on
 * its piece of network, within 40% of that piece's span.
 */
export const SERVICE_LENGTH_RULES = {
  maxStations: 20,
  maxShareOfSpan: 0.4,
  /** Owner, 2026-11-19: no one- or two-stop services. */
  minStations: 4,
} as const;
/** A line carries on from one track into another turning at most this far, degrees. */
export const THROUGH_RUNNING_MAX_TURN_DEG = 60;
/** How far out a line's heading is read to rank the ways on at a station, km. */
const HEADING_SIGHT_KM = 15;
/**
 * How far out the way a track faces is read for whether trains can run on at a junction, km: past the
 * station throat (spec 2026-11-20, real turning limits: the direction a joining line faces about
 * 1–3 km out decides which way its trains can run on).
 */
const FACING_SIGHT_KM = 3;
/** More than this far back from the way a track faces needs a reversal or a triangle (spec 2026-11-20, junction rule). */
export const JUNCTION_RUN_ON_MAX_TURN_DEG = 90;
/** A chord's pairing counts this many degrees worse than the direct track's (it is the secondary way). */
const CHORD_RANK_DEG = 15;
/** A branch joining a line turns at most this far at the junction (a right angle: owner rulings, Kang 89° yes, Wintella 116° no). */
const BRANCH_JOIN_MAX_TURN_DEG = 90;

interface Stretch {
  route: Route;
  a: number;
  b: number;
  km: number;
}

export function deriveRailServices(
  state: WorldState,
  railRoutes: readonly Route[],
  /** Stations that are ports (the planner's water ports: a service may end at a port). */
  ports: ReadonlySet<number>,
): RailService[] {
  const R = state.meta.planetRadiusMeters;
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const stretches: Stretch[] = [];
  for (const r of railRoutes) {
    if (r.fromSettlementId === r.toSettlementId || r.coordinates.length < 4) continue;
    if (!byId.has(r.fromSettlementId) || !byId.has(r.toSettlementId)) continue;
    stretches.push({ route: r, a: r.fromSettlementId, b: r.toSettlementId, km: (r.lengthMeters ?? lineMeters(r.coordinates, R)) / 1000 });
  }
  if (stretches.length === 0) return [];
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

  // ---- 2. Lines: chains of pairings, from each free end (and round each ring, from a hub).
  interface Line {
    stations: number[];
    stretches: number[];
  }
  const readLines = (): Line[] => {
    const seen = new Uint8Array(stretches.length);
    const lines: Line[] = [];
    const walk = (s0: number, v0: number): void => {
      const line: Line = { stations: [v0], stretches: [] };
      let s = s0;
      let at = v0;
      while (s >= 0 && !seen[s]) {
        seen[s] = 1;
        line.stretches.push(s);
        at = otherEnd(s, at);
        line.stations.push(at);
        s = partner[slot(s, at)]!;
      }
      lines.push(line);
    };
    for (let s = 0; s < stretches.length; s++) {
      if (seen[s]) continue;
      for (const v of [stretches[s]!.a, stretches[s]!.b]) if (!seen[s] && partner[slot(s, v)] === -1) walk(s, v);
    }
    for (let s = 0; s < stretches.length; s++) {
      if (seen[s]) continue;
      // A ring: opened at its first hub (or where it is entered).
      const v = hubs.has(stretches[s]!.a) ? stretches[s]!.a : stretches[s]!.b;
      walk(s, v);
    }
    return lines;
  };
  const shortfall = (lines: Line[]): number => lines.reduce((t, l) => t + Math.max(0, SERVICE_LENGTH_RULES.minStations - new Set(l.stations).size), 0);

  // ---- 3. Lines too short: the pairing at their ends changed, where that shortens no line overall.
  for (let round = 0; round < 4 * stretches.length; round++) {
    const lines = readLines();
    const before = shortfall(lines);
    if (before === 0) break;
    let improved = false;
    const shortOnes = lines.filter((l) => new Set(l.stations).size < SERVICE_LENGTH_RULES.minStations).sort((x, y) => x.stations.length - y.stations.length);
    for (const line of shortOnes) {
      const ends: Array<[number, number]> = [
        [line.stations[0]!, line.stretches[0]!],
        [line.stations[line.stations.length - 1]!, line.stretches[line.stretches.length - 1]!],
      ];
      for (const [v, e] of ends) {
        if (partner[slot(e, v)] !== -1) continue;
        const all = legsAt
          .get(v)!
          .map((l) => l.s)
          .filter((f) => f !== e && !line.stretches.includes(f))
          .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y);
        // Within the turn limit only (owner, 2026-11-19: reversing at an end station onto a chord
        // drew a Y, Jiuhuque and Leim).
        const options = all.filter((f) => runsOn(v, e, f) && turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG);
        for (const f of options) {
          // Never at the cost of a straighter line: a track already carrying straighter on keeps it
          // (owner, 2026-11-19: Kunhuanche–Jiuquang–Wuwei, not Kang onto Wuwei).
          const held = partner[slot(f, v)]!;
          if (held >= 0 && turnDeg(v, f, held) < turnDeg(v, e, f)) continue;
          // Nor a chord that is the way on, by the direct track that dead-ends beside it.
          if (held >= 0 && deadEndsBesideChord(v, e) && chordIsWayOn(v, held)) continue;
          const g = unpair(v, f);
          pair(v, e, f);
          if (shortfall(readLines()) < before) {
            improved = true;
            break;
          }
          unpair(v, e);
          if (g >= 0) pair(v, f, g);
        }
        if (improved) break;
      }
      if (improved) break;
    }
    if (!improved) break;
  }

  // ---- 4. Lines over the caps: cut at the hub where they bend most, keeping both parts long enough.
  for (let round = 0; round < stretches.length; round++) {
    let cut = false;
    for (const line of readLines()) {
      const caps = capsAt(line.stations[0]!);
      const km = line.stretches.reduce((t, s) => t + stretches[s]!.km, 0);
      const n = line.stations.length;
      if (n <= caps.stations && km <= caps.km) continue;
      const min = SERVICE_LENGTH_RULES.minStations;
      // Where the line bends most among its hubs (a line ends best where it turns: Suzdal), then
      // nearest the middle.
      const bend = (i: number): number => turnDeg(line.stations[i]!, line.stretches[i - 1]!, line.stretches[i]!);
      const at = [...Array(n).keys()]
        .filter((i) => i >= min - 1 && i <= n - min)
        .sort(
          (i, j) =>
            Number(hubs.has(line.stations[j]!)) - Number(hubs.has(line.stations[i]!)) ||
            Math.round(bend(j) / 10) - Math.round(bend(i) / 10) ||
            Math.abs(i - (n - 1) / 2) - Math.abs(j - (n - 1) / 2),
        )[0];
      if (at === undefined) continue;
      unpair(line.stations[at]!, line.stretches[at - 1]!);
      cut = true;
      break;
    }
    if (!cut) break;
  }

  // ---- 5. A short line whose end meets the free end of another line, the track and the line
  // running on, is joined to it (no overlap: owner, 2026-11-19, no shuttles laid over other lines).
  // ---- 4b. A line bending too tightly at a station with two tracks ends there, where both parts
  // keep the minimum (owner, 2026-11-19: Mart–Augsburg–Suvarvarak), the tightest bend first.
  for (let round = 0; round < stretches.length; round++) {
    let cut = false;
    for (const line of readLines()) {
      const min = SERVICE_LENGTH_RULES.minStations;
      const n = line.stations.length;
      let at = -1;
      let worst = THROUGH_RUNNING_MAX_TURN_DEG;
      for (let i = min - 1; i <= n - min; i++) {
        const v = line.stations[i]!;
        if (legsAt.get(v)!.length !== 2) continue;
        const bend = turnDeg(v, line.stretches[i - 1]!, line.stretches[i]!);
        if (bend > worst) (worst = bend), (at = i);
      }
      if (at < 0) continue;
      unpair(line.stations[at]!, line.stretches[at - 1]!);
      cut = true;
      break;
    }
    if (!cut) break;
  }

  // Where a short line's way on is the free end of another line, the track and the line both running
  // on (no tight bend: Amana), the two are one line: joined, not overlaid.
  for (let joined = true; joined; ) {
    joined = false;
    const currentLines = readLines();
    const servedByLongNow = new Set<number>();
    for (const l of currentLines) if (new Set(l.stations).size >= SERVICE_LENGTH_RULES.minStations) for (const x of l.stations) servedByLongNow.add(x);
    for (const line of currentLines) {
      if (new Set(line.stations).size >= SERVICE_LENGTH_RULES.minStations) continue;
      for (const side of [0, 1] as const) {
        const v = side === 1 ? line.stations[line.stations.length - 1]! : line.stations[0]!;
        const e = side === 1 ? line.stretches[line.stretches.length - 1]! : line.stretches[0]!;
        if (partner[slot(e, v)] !== -1) continue;
        const maxTurn = line.stretches.length === 1 && legsAt.get(v)!.length === 2 && !servedByLongNow.has(v) ? JUNCTION_RUN_ON_MAX_TURN_DEG : THROUGH_RUNNING_MAX_TURN_DEG;
        const free = legsAt
          .get(v)!
          .map((l) => l.s)
          .filter((f) => f !== e && !line.stretches.includes(f) && partner[slot(f, v)] === -1 && runsOn(v, e, f) && turnDeg(v, e, f) <= maxTurn)
          .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y)[0];
        if (free === undefined) continue;
        pair(v, e, free);
        joined = true;
        break;
      }
      if (joined) break;
    }
  }
  // ---- 5c. A line ends at the more important terminus: where its last stretch runs from a junction
  // to a lesser place while a seat's branch, with no line of its own, leaves the same junction
  // within a branch's turn, the line goes to the seat (owner, 2026-11-20: the Grov line should run
  // to Yanovgorskol, a provincial seat on a spur, not on to Pukhov; research: termini at the places
  // of most demand). The lesser branch is then a branch like any other.
  const TIER_RANK: Record<string, number> = { capital: 3, provincial: 2, municipal: 1 };
  const weight = (id: number): [number, number] => [TIER_RANK[byId.get(id)!.administrativeTier] ?? 0, popOf(id)];
  const moreImportant = (x: number, y: number): boolean => {
    const [tx, px] = weight(x);
    const [ty, py] = weight(y);
    return tx > ty || (tx === ty && px > py);
  };
  for (let round = 0; round < stretches.length; round++) {
    let moved = false;
    const lines = readLines();
    for (const line of lines) {
      if (moved || new Set(line.stations).size < SERVICE_LENGTH_RULES.minStations) continue;
      for (const side of [0, 1] as const) {
        if (moved) break;
        const n = line.stations.length;
        const term = side === 0 ? line.stations[0]! : line.stations[n - 1]!;
        const j = side === 0 ? line.stations[1]! : line.stations[n - 2]!;
        const last = side === 0 ? line.stretches[0]! : line.stretches[n - 2]!;
        const into = side === 0 ? line.stretches[1]! : line.stretches[n - 3]!;
        for (const stub of lines) {
          if (stub === line || stub.stretches.length !== 1 || (TIER_RANK[byId.get(stub.stations[0] === j ? stub.stations[1]! : stub.stations[0]!)!.administrativeTier] ?? 0) < 2) continue;
          const b = stub.stretches[0]!;
          if (!stub.stations.includes(j) || partner[slot(b, j)] !== -1) continue;
          const seat = otherEnd(b, j);
          if (legsAt.get(seat)!.length !== 1 || !moreImportant(seat, term)) continue;
          if (trackDeg(j, into, b) > THROUGH_RUNNING_MAX_TURN_DEG || turnDeg(j, into, b) > BRANCH_JOIN_MAX_TURN_DEG) continue;
          unpair(j, into);
          pair(j, into, b);
          void last;
          moved = true;
          break;
        }
      }
    }
    if (!moved) break;
  }

  // ---- 5b. Two short branches are one line through the track between them, where a train runs
  // through every station on the way without reversing (owner, 2026-11-19: Kang to Abilley is one
  // line, not two shuttles; services may share track when each is a meaningful line running the
  // same way). Pairs are taken shortest first, within the caps. Through each station the line turns
  // within the limit at the station and on its heading some way out (owner, 2026-11-23: Ederva–
  // Yanovgorskol–Pukhov).
  // A direct stretch whose chord carries the line on (it dead-ends beside the chord) is the
  // triangle's spare side, as a chord is when unused: no branch to make a line of (owner,
  // 2026-11-20: Aniquet–Tiao, spare once the Elen line ran on over the chord, became a line turning
  // 69° at Tiao onto Qing's).
  const isSpareSide = (f: number): boolean => {
    const st = stretches[f]!;
    return (deadEndsBesideChord(st.a, f) && legsAt.get(st.a)!.some((l) => chordIsWayOn(st.a, l.s))) || (deadEndsBesideChord(st.b, f) && legsAt.get(st.b)!.some((l) => chordIsWayOn(st.b, l.s)));
  };
  const stubs = readLines().filter((l) => new Set(l.stations).size < SERVICE_LENGTH_RULES.minStations && !l.stretches.every(isChord) && !l.stretches.every(isSpareSide));
  const stubEnds: Array<{ stub: number; v: number; e: number }> = [];
  stubs.forEach((l, i) => {
    for (const [v, e] of [
      [l.stations[0]!, l.stretches[0]!],
      [l.stations[l.stations.length - 1]!, l.stretches[l.stretches.length - 1]!],
    ] as const) {
      if (partner[slot(e, v)] === -1 && legsAt.get(v)!.length > 1) stubEnds.push({ stub: i, v, e });
    }
  });
  interface Link {
    a: number;
    b: number;
    km: number;
    stations: number[];
    stretches: number[];
  }
  const links: Link[] = [];
  for (const from of stubEnds) {
    // Shortest run from this end, over (stretch, station) states, through every station without reversing.
    const best = new Map<string, { km: number; prev: string | null; s: number; at: number }>();
    const heap: Array<[number, string]> = [];
    const caps = capsAt(from.v);
    for (const l of legsAt.get(from.v)!) {
      if (l.s === from.e || stubs[from.stub]!.stretches.includes(l.s) || trackDeg(from.v, from.e, l.s) > THROUGH_RUNNING_MAX_TURN_DEG || turnDeg(from.v, from.e, l.s) > THROUGH_RUNNING_MAX_TURN_DEG) continue;
      const at = otherEnd(l.s, from.v);
      const key = `${l.s}@${at}`;
      best.set(key, { km: stretches[l.s]!.km, prev: null, s: l.s, at });
      heap.push([stretches[l.s]!.km, key]);
    }
    while (heap.length > 0) {
      heap.sort((x, y) => x[0] - y[0]);
      const [km, key] = heap.shift()!;
      const cur = best.get(key)!;
      if (km > cur.km || km > caps.km) continue;
      for (const to of stubEnds) {
        if (to.stub === from.stub || to.v !== cur.at || trackDeg(cur.at, cur.s, to.e) > THROUGH_RUNNING_MAX_TURN_DEG || turnDeg(cur.at, cur.s, to.e) > THROUGH_RUNNING_MAX_TURN_DEG) continue;
        const path: number[] = [];
        for (let k: string | null = key; k; k = best.get(k)!.prev) path.push(best.get(k)!.s);
        path.reverse();
        const st: number[] = [from.v];
        for (const s of path) st.push(otherEnd(s, st[st.length - 1]!));
        links.push({ a: stubEnds.indexOf(from), b: stubEnds.indexOf(to), km, stations: st, stretches: path });
      }
      for (const l of legsAt.get(cur.at)!) {
        if (l.s === cur.s || trackDeg(cur.at, cur.s, l.s) > THROUGH_RUNNING_MAX_TURN_DEG || turnDeg(cur.at, cur.s, l.s) > THROUGH_RUNNING_MAX_TURN_DEG) continue;
        const at = otherEnd(l.s, cur.at);
        if (at === from.v) continue;
        const nk = `${l.s}@${at}`;
        const nkm = km + stretches[l.s]!.km;
        if (nkm < (best.get(nk)?.km ?? Infinity)) {
          best.set(nk, { km: nkm, prev: key, s: l.s, at });
          heap.push([nkm, nk]);
        }
      }
    }
  }
  links.sort((x, y) => x.km - y.km || x.a - y.a || x.b - y.b);
  const usedStub = new Set<number>();
  const paired: Line[] = [];
  for (const k of links) {
    const A = stubEnds[k.a]!;
    const B = stubEnds[k.b]!;
    if (usedStub.has(A.stub) || usedStub.has(B.stub)) continue;
    const la = stubs[A.stub]!;
    const lb = stubs[B.stub]!;
    const aIds = la.stations[la.stations.length - 1] === A.v ? la : { stations: [...la.stations].reverse(), stretches: [...la.stretches].reverse() };
    const bIds = lb.stations[0] === B.v ? lb : { stations: [...lb.stations].reverse(), stretches: [...lb.stretches].reverse() };
    const stations = [...aIds.stations, ...k.stations.slice(1), ...bIds.stations.slice(1)];
    if (new Set(stations).size !== stations.length) continue;
    const caps = capsAt(A.v);
    if (stations.length > caps.stations) continue;
    usedStub.add(A.stub);
    usedStub.add(B.stub);
    paired.push({ stations, stretches: [...aIds.stretches, ...k.stretches, ...bIds.stretches] });
  }
  const pairedStretchKey = new Set(stubs.filter((_, i) => usedStub.has(i)).map((l) => l.stretches.join(',')));

  const isSeatStation = (v: number): boolean => byId.get(v)!.administrativeTier === 'capital' || byId.get(v)!.administrativeTier === 'provincial';
  // ---- 6. A branch still short runs its trains through onto the line it joins, where the join is
  // smooth (the track and the line run on: within the limit both ways), along that line in the same
  // direction to the next hub that brings it to the minimum (owner, 2026-11-19: several services
  // may share track, when each is a meaningful line running the same way through the shared part;
  // a branch meeting at a right or acute angle gets none).
  // Stations a line of the minimum length or more calls at.
  const longLineAt = new Set<number>();
  for (const l of [...paired, ...readLines()]) if (new Set(l.stations).size >= SERVICE_LENGTH_RULES.minStations) for (const v of l.stations) longLineAt.add(v);
  const services: Line[] = [...paired];
  for (const line of readLines()) {
    if (pairedStretchKey.has(line.stretches.join(','))) continue;
    if (new Set(line.stations).size >= SERVICE_LENGTH_RULES.minStations) {
      services.push(line);
      continue;
    }
    // A triangle's chord is secondary track (R2): used by a line that pairs onto it, it is not a line
    // of its own made up to length over another where its stations have lines already (owner,
    // 2026-11-19: Leim–Menbornborms–Suvarvarak turned the corner at the triangle)…
    // …unless the station it serves would otherwise have only a shuttle (Peng: the chord is how its
    // trains run on without turning at Yunhanlun).
    if ((line.stretches.every(isChord) || line.stretches.every(isSpareSide)) && line.stations.every((v) => longLineAt.has(v))) continue;
    let best: Line | null = null;
    // Ending at a seat is tried first; where neither side then reaches the minimum, the branch's right
    // angle holds at a seat too (a line, not a shuttle).
    for (const strictSeats of [true, false]) {
    if (best) break;
    for (const side of [0, 1] as const) {
      const v = side === 1 ? line.stations[line.stations.length - 1]! : line.stations[0]!;
      const e = side === 1 ? line.stretches[line.stretches.length - 1]! : line.stretches[0]!;
      const onto = legsAt
        .get(v)!
        .map((l) => l.s)
        // A branch joining a line turns at most a right angle as the eye reads it, not only 3 km out.
        // A seat is a good place to end: there the branch's trains run on only within the through-running
        // limit, not the branch's right angle (owner, 2026-11-23: Ederva–Yanovgorskol–Pukhov "has a
        // perfectly good stopping place at Yanov").
        .filter((f) => f !== e && !line.stretches.includes(f) && runsOn(v, e, f) && turnDeg(v, e, f) <= (strictSeats && isSeatStation(v) ? THROUGH_RUNNING_MAX_TURN_DEG : BRANCH_JOIN_MAX_TURN_DEG))
        .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y)[0];
      if (onto === undefined) continue;
      const ext: Line = side === 1 ? { stations: [...line.stations], stretches: [...line.stretches] } : { stations: [...line.stations].reverse(), stretches: [...line.stretches].reverse() };
      let s = onto;
      let at = v;
      let reached = false;
      while (s >= 0 && !ext.stretches.includes(s)) {
        const nextAt = otherEnd(s, at);
        if (ext.stations.includes(nextAt)) break;
        ext.stretches.push(s);
        ext.stations.push(nextAt);
        at = nextAt;
        if (ext.stations.length >= SERVICE_LENGTH_RULES.minStations && hubs.has(at)) {
          reached = true;
          break;
        }
        // On along the line it joined; where that line was cut for length, on along the straightest
        // track that runs on (a cut is no place the branch's trains must turn).
        const cur = s;
        const here = at;
        s = partner[slot(cur, here)]!;
        if (s < 0) {
          // Within its first stations a branch is still joining the network and may turn up to a
          // right angle there (owner, 2026-11-19/20: Kang onto the line at 89° was right, Wintella
          // at 116° was not), never back on the drawn track.
          const limit = ext.stations.length < SERVICE_LENGTH_RULES.minStations ? BRANCH_JOIN_MAX_TURN_DEG : THROUGH_RUNNING_MAX_TURN_DEG;
          s =
            legsAt
              .get(here)!
              .map((l) => l.s)
              .filter((f) => f !== cur && trackDeg(here, cur, f) <= THROUGH_RUNNING_MAX_TURN_DEG && turnDeg(here, cur, f) <= limit)
              .sort((x, y) => turnDeg(here, cur, x) - turnDeg(here, cur, y) || x - y)[0] ?? -1;
        }
      }
      if (reached && (!best || ext.stations.length < best.stations.length)) best = ext;
    }
    }
    services.push(best ?? line);
  }

  // ---- 6b. Lines share track (standing owner rule; spec 2026-11-20, Chaoxian): a line that ends at a
  // junction where its track runs on smoothly (within the limit on the drawn track and on the line's
  // heading some way out) does not stop one station short: its trains run on along that track, on
  // whatever line already uses it, to the next hub, within the length caps.
  for (const line of services) {
    for (const side of [0, 1] as const) {
      const v = side === 1 ? line.stations[line.stations.length - 1]! : line.stations[0]!;
      const e = side === 1 ? line.stretches[line.stretches.length - 1]! : line.stretches[0]!;
      if (legsAt.get(v)!.length < 3) continue;
      const onto = legsAt
        .get(v)!
        .map((l) => l.s)
        // On the drawn track and on the line's heading some way out (owner, 2026-11-23: the Anost line
        // ran on round Tanost and Traugsburg in a U, 99° and 64° as the eye reads them).
        .filter((f) => f !== e && !line.stretches.includes(f) && !isChord(f) && runsOn(v, e, f) && turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG)
        .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y)[0];
      if (onto === undefined) continue;
      const addS: number[] = [];
      const addV: number[] = [];
      let s = onto;
      let at = v;
      let reached = false;
      while (s >= 0 && !line.stretches.includes(s) && !addS.includes(s)) {
        const nextAt = otherEnd(s, at);
        if (line.stations.includes(nextAt) || addV.includes(nextAt)) break;
        // Within the length caps (R15). Any number of services may share a stretch (owner, 2026-11-25:
        // "four trains sharing the same track is fine"; the 2026-11-19 remark was about overlapping lines).
        if (new Set(line.stations).size + addV.length + 1 > capsAt(v).stations) break;
        addS.push(s);
        addV.push(nextAt);
        const cur = s;
        at = nextAt;
        if (hubs.has(at) || legsAt.get(at)!.length !== 2) {
          reached = true;
          break;
        }
        // Through a plain station the track carries on into its one other track, where trains run on.
        const other = legsAt.get(at)!.map((l) => l.s).find((f) => f !== cur);
        s = other !== undefined && trackDeg(at, cur, other) <= THROUGH_RUNNING_MAX_TURN_DEG ? other : -1;
      }
      if (!reached) continue;
      if (side === 1) {
        line.stretches.push(...addS);
        line.stations.push(...addV);
      } else {
        line.stretches.unshift(...[...addS].reverse());
        line.stations.unshift(...[...addV].reverse());
      }
    }
  }

  // ---- 6c. One line, not two: a line that is a run of another line's stations plus one station
  // beyond the other's end (it ran on from a short end over the same track) is that other line,
  // carried on to the extra station (owner, 2026-11-21: Dahlia–…–Tianming–Lunhangsong beside
  // Wilia–…–Dahlia–…–Tianming).
  for (let changed = true; changed; ) {
    changed = false;
    for (let ia = 0; ia < services.length && !changed; ia++) {
      const a = services[ia]!;
      for (const side of [0, 1] as const) {
        if (changed) break;
        // Read a so that its overlap comes first and its own continuation `extra` last.
        const st = side === 1 ? a.stations : [...a.stations].reverse();
        const sr = side === 1 ? a.stretches : [...a.stretches].reverse();
        // Longest overlap first: rest = st[0..k], extra = st[k+1..].
        for (let k = st.length - 2; k >= 1 && !changed; k--) {
          const rest = st.slice(0, k + 1);
          const restS = sr.slice(0, k);
          const extra = st.slice(k + 1);
          const extraS = sr.slice(k);
          for (let ib = 0; ib < services.length; ib++) {
            if (ib === ia) continue;
            const b = services[ib]!;
            if (b.stations.length + extra.length > capsAt(b.stations[0]!).stations || extra.some((v) => b.stations.includes(v))) continue;
            for (const forward of [true, false]) {
              const bs = forward ? b.stations : [...b.stations].reverse();
              const bS = forward ? b.stretches : [...b.stretches].reverse();
              if (bs.length < rest.length) continue;
              // b ends with a's overlap, the same stations over the same track.
              if (!rest.every((v, j) => bs[bs.length - rest.length + j] === v)) continue;
              if (!restS.every((x, j) => bS[bS.length - restS.length + j] === x)) continue;
              if (forward) {
                b.stations.push(...extra);
                b.stretches.push(...extraS);
              } else {
                b.stations.unshift(...[...extra].reverse());
                b.stretches.unshift(...[...extraS].reverse());
              }
              services.splice(ia, 1);
              changed = true;
              break;
            }
            if (changed) break;
          }
        }
      }
    }
  }

  // No short line all of whose stations a line of the minimum serves already: the other side of a
  // triangle (Pukhov–Suzdal, Yunhanlun–Peng) carries no shuttle beside them (owner, 2026-11-19: a
  // hint of a shuttle at Suzdal).
  const servedByLong = new Set<number>();
  for (const l of services) if (new Set(l.stations).size >= SERVICE_LENGTH_RULES.minStations) for (const v of l.stations) servedByLong.add(v);
  for (let i = services.length - 1; i >= 0; i--) {
    const l = services[i]!;
    if (new Set(l.stations).size < SERVICE_LENGTH_RULES.minStations && l.stations.every((v) => servedByLong.has(v))) services.splice(i, 1);
  }

  // Service kind and trains a day are set by the service-level calculation (placeholder until it lands).
  return services.map((l, id) => ({ id, stationIds: l.stations, routeIds: l.stretches.map((s) => stretches[s]!.route.id), kind: 'passenger' as const, trainsPerDay: 0 }));
}

/** Unit direction (east, north) in which the drawn track leaves the station at (lon, lat), `km` out. */
export function leavingDirection(coords: Float32Array, lon: number, lat: number, km: number): [number, number] {
  const n = coords.length / 2;
  const d0 = (coords[0]! - lon) ** 2 + (coords[1]! - lat) ** 2;
  const d1 = (coords[2 * n - 2]! - lon) ** 2 + (coords[2 * n - 1]! - lat) ** 2;
  const fwd = d0 <= d1;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return [coords[2 * i]!, coords[2 * i + 1]!];
  };
  const [lon0, lat0] = at(0);
  const cos = detCos((lat0 * Math.PI) / 180);
  let dx = 0;
  let dy = 0;
  for (let k = 1; k < n; k++) {
    const [x, y] = at(k);
    dx = (x - lon0) * cos;
    dy = y - lat0;
    if (Math.hypot(dx, dy) * 111 >= km) break;
  }
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
}

function lineMeters(coords: Float32Array, R: number): number {
  let m = 0;
  for (let k = 0; k + 3 < coords.length; k += 2) m += haversineMeters(coords[k]!, coords[k + 1]!, coords[k + 2]!, coords[k + 3]!, R);
  return m;
}
