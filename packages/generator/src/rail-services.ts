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
 *     At a station with two tracks the drawn track decides (the line goes the one way it can); at a
 *     junction the lines' headings some way out decide, as the eye reads them, so a line runs
 *     straight across a junction and one meeting another at about a right angle ends there.
 *  2. A line is a chain of pairings; each is one service.
 *  3. A line shorter than SERVICE_LENGTH_RULES.minStations has the pairing at its end changed, to
 *     the next straightest track within the limit (or, at an end station, any: trains reverse there),
 *     where that leaves no line shorter overall (owner: no one- or two-stop services). A branch that
 *     meets every other track at about a right angle keeps a shuttle to its junction (R8).
 *  4. A line longer than the caps (R15) is cut at the hub nearest its middle.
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
  /** Degrees a line turns carrying on from track `e` into track `f` at `v` (0 = straight on). */
  const turnDeg = (v: number, e: number, f: number): number => {
    const legs = legsAt.get(v)!;
    const le = legs.find((l) => l.s === e)!;
    const lf = legs.find((l) => l.s === f)!;
    const [x, y] = legs.length >= 3 ? [le.far, lf.far] : [le.dir, lf.dir];
    return 180 - Math.acos(Math.max(-1, Math.min(1, x[0] * y[0] + x[1] * y[1]))) * (180 / Math.PI);
  };
  const runsOn = (v: number, e: number, f: number): boolean => e !== f && turnDeg(v, e, f) <= THROUGH_RUNNING_MAX_TURN_DEG;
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
    for (const x of legs) for (const y of legs) if (x.s < y.s && runsOn(v, x.s, y.s)) pairs.push([turnDeg(v, x.s, y.s), x.s, y.s]);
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
        const reverse = isEndStation(v);
        const all = legsAt
          .get(v)!
          .map((l) => l.s)
          .filter((f) => f !== e && !line.stretches.includes(f))
          .sort((x, y) => turnDeg(v, e, x) - turnDeg(v, e, y) || x - y);
        // Within the turn limit, or reversing at an end station. A branch that meets every other
        // track at about a right angle keeps its own shuttle to the junction (R8; owner: a line
        // meeting another at a right angle ends there).
        const options = all.filter((f) => runsOn(v, e, f) || reverse);
        for (const f of options) {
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

  // ---- 4. Lines over the caps: cut at the hub nearest the middle, keeping both parts long enough.
  for (let round = 0; round < stretches.length; round++) {
    let cut = false;
    for (const line of readLines()) {
      const caps = capsAt(line.stations[0]!);
      const km = line.stretches.reduce((t, s) => t + stretches[s]!.km, 0);
      const n = line.stations.length;
      if (n <= caps.stations && km <= caps.km) continue;
      const min = SERVICE_LENGTH_RULES.minStations;
      const at = [...Array(n).keys()]
        .filter((i) => i >= min - 1 && i <= n - min)
        .sort((i, j) => Number(hubs.has(line.stations[j]!)) - Number(hubs.has(line.stations[i]!)) || Math.abs(i - (n - 1) / 2) - Math.abs(j - (n - 1) / 2))[0];
      if (at === undefined) continue;
      unpair(line.stations[at]!, line.stretches[at - 1]!);
      cut = true;
      break;
    }
    if (!cut) break;
  }

  return readLines().map((l, id) => ({ id, stationIds: l.stations, routeIds: l.stretches.map((s) => stretches[s]!.route.id) }));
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
