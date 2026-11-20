import { haversineMeters, type RailService, type Route, type WorldState } from '@fantasy-maps/core';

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
/** How far out a line's heading is read at a junction, km (past the station throat). */
const HEADING_SIGHT_KM = 15;
/** A chord's pairing counts this many degrees worse than the direct track's (it is the secondary way). */
const CHORD_RANK_DEG = 15;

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
  const legsAt = new Map<number, Array<{ s: number; dir: [number, number]; far: [number, number] }>>();
  for (let i = 0; i < stretches.length; i++) {
    const st = stretches[i]!;
    for (const at of [st.a, st.b]) {
      const s = byId.get(at)!;
      (legsAt.get(at) ?? legsAt.set(at, []).get(at)!).push({
        s: i,
        dir: leavingDirection(st.route.coordinates, s.lon, s.lat, 0.5),
        far: leavingDirection(st.route.coordinates, s.lon, s.lat, HEADING_SIGHT_KM),
      });
    }
  }
  /** Degrees a line turns carrying on from track `e` into track `f` at `v` as the eye reads it (headings some way out; 0 = straight on). */
  const turnDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const le = legs.find((l) => l.s === e)!;
    const lf = legs.find((l) => l.s === f)!;
    const [x, y] = [le.far, lf.far];
    return 180 - Math.acos(Math.max(-1, Math.min(1, x[0] * y[0] + x[1] * y[1]))) * (180 / Math.PI);
  };
  const isChord = (s: number): boolean => (stretches[s]!.route.sharedSpans?.length ?? 0) > 0;
  /** Degrees the drawn track turns from `e` into `f` at `v`, as it leaves the station. */
  const trackDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const a = legs.find((l) => l.s === e)!.dir;
    const b = legs.find((l) => l.s === f)!.dir;
    return 180 - Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * (180 / Math.PI);
  };
  // A line carries on only where the track does (owner, 2026-11-19: trains reverse at the end of a
  // line, never in its middle) and, at a junction, where the line runs on as the eye reads it. At a
  // station with two tracks the line goes the one way the track goes; a bend too tight there ends
  // it only where both parts are lines of their own (step 4b).
  const runsOn = (v: number, e: number, f: number): boolean =>
    e !== f && trackDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG && (legsAt.get(v)!.length < 3 || turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG);
  /** An end station: no two of its tracks carry on into each other (trains reverse there). */
  const isEndStation = (v: number): boolean => {
    const legs = legsAt.get(v)!;
    for (const x of legs) for (const y of legs) if (x.s < y.s && runsOn(v, x.s, y.s)) return false;
    return true;
  };
  const stationIds = [...legsAt.keys()].sort((x, y) => x - y);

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
    // A triangle's chord is the secondary way (R2): it loses a near tie with the direct track.
    const rank = (e: number, f: number): number => turnDeg(v, e, f) + (isChord(e) || isChord(f) ? CHORD_RANK_DEG : 0);
    for (const x of legs) for (const y of legs) if (x.s < y.s && runsOn(v, x.s, y.s)) pairs.push([rank(x.s, y.s), x.s, y.s]);
    pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
    for (const [, e, f] of pairs) if (partner[slot(e, v)] === -1 && partner[slot(f, v)] === -1) pair(v, e, f);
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
        const options = all.filter((f) => runsOn(v, e, f));
        for (const f of options) {
          // Never at the cost of a straighter line: a track already carrying straighter on keeps it
          // (owner, 2026-11-19: Kunhuanche–Jiuquang–Wuwei, not Kang onto Wuwei).
          const held = partner[slot(f, v)]!;
          if (held >= 0 && turnDeg(v, f, held) < turnDeg(v, e, f)) continue;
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
    for (const line of readLines()) {
      if (new Set(line.stations).size >= SERVICE_LENGTH_RULES.minStations) continue;
      for (const side of [0, 1] as const) {
        const v = side === 1 ? line.stations[line.stations.length - 1]! : line.stations[0]!;
        const e = side === 1 ? line.stretches[line.stretches.length - 1]! : line.stretches[0]!;
        if (partner[slot(e, v)] !== -1) continue;
        const free = legsAt
          .get(v)!
          .map((l) => l.s)
          .filter((f) => f !== e && !line.stretches.includes(f) && partner[slot(f, v)] === -1 && runsOn(v, e, f) && turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG)
          .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y)[0];
        if (free === undefined) continue;
        pair(v, e, free);
        joined = true;
        break;
      }
      if (joined) break;
    }
  }
  // ---- 6. A branch still short runs its trains through onto the line it joins, where the join is
  // smooth (the track and the line run on: within the limit both ways), along that line in the same
  // direction to the next hub that brings it to the minimum (owner, 2026-11-19: several services
  // may share track, when each is a meaningful line running the same way through the shared part;
  // a branch meeting at a right or acute angle gets none).
  const services: Line[] = [];
  for (const line of readLines()) {
    if (new Set(line.stations).size >= SERVICE_LENGTH_RULES.minStations) {
      services.push(line);
      continue;
    }
    // A triangle's chord is secondary track (R2): used by a line that pairs onto it, it is never a
    // line of its own made up to length over another (owner, 2026-11-19: Leim–Menbornborms–
    // Suvarvarak turned the corner at the triangle).
    if (line.stretches.every(isChord)) continue;
    let best: Line | null = null;
    for (const side of [0, 1] as const) {
      const v = side === 1 ? line.stations[line.stations.length - 1]! : line.stations[0]!;
      const e = side === 1 ? line.stretches[line.stretches.length - 1]! : line.stretches[0]!;
      const onto = legsAt
        .get(v)!
        .map((l) => l.s)
        .filter((f) => f !== e && !line.stretches.includes(f) && trackDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG && turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG)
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
          s =
            legsAt
              .get(here)!
              .map((l) => l.s)
              .filter((f) => f !== cur && runsOn(here, cur, f) && turnDeg(here, cur, f) <= THROUGH_RUNNING_MAX_TURN_DEG)
              .sort((x, y) => turnDeg(here, cur, x) - turnDeg(here, cur, y) || x - y)[0] ?? -1;
        }
      }
      if (reached && (!best || ext.stations.length < best.stations.length)) best = ext;
    }
    services.push(best ?? line);
  }

  return services.map((l, id) => ({ id, stationIds: l.stations, routeIds: l.stretches.map((s) => stretches[s]!.route.id) }));
}

/** Unit direction (east, north) in which the drawn track leaves the station at (lon, lat), `km` out. */
function leavingDirection(coords: Float32Array, lon: number, lat: number, km: number): [number, number] {
  const n = coords.length / 2;
  const d0 = (coords[0]! - lon) ** 2 + (coords[1]! - lat) ** 2;
  const d1 = (coords[2 * n - 2]! - lon) ** 2 + (coords[2 * n - 1]! - lat) ** 2;
  const fwd = d0 <= d1;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return [coords[2 * i]!, coords[2 * i + 1]!];
  };
  const [lon0, lat0] = at(0);
  const cos = Math.cos((lat0 * Math.PI) / 180);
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
