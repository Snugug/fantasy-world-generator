import type { ServicesNetwork, ServicesStart } from './services-network.js';
import {
  BRANCH_JOIN_MAX_TURN_DEG,
  JUNCTION_RUN_ON_MAX_TURN_DEG,
  SERVICE_LENGTH_RULES,
  THROUGH_RUNNING_MAX_TURN_DEG,
} from './services-rules.js';

// ---- 2. Lines: chains of pairings, from each free end (and round each ring, from a hub).
export interface Line {
  stations: number[];
  stretches: number[];
}
/** Lines read through the stations: stretches joined end to end where a train runs through. */
export function servicesLines(startPart: ServicesStart, networkPart: ServicesNetwork) {
  const { byId, stretches } = startPart;
  const {
    capsAt, chordIsWayOn, deadEndsBesideChord, hubs, legsAt, otherEnd, pair, partner, popOf, runsOn, slot, trackDeg, turnDeg, unpair,
  } = networkPart;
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
  return { readLines };
}

export type ServicesLines = ReturnType<typeof servicesLines>;
