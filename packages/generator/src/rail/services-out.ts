import type { Line, ServicesLines } from './services-lines.js';
import type { ServicesNetwork, ServicesStart } from './services-network.js';
import { BRANCH_JOIN_MAX_TURN_DEG, SERVICE_LENGTH_RULES, THROUGH_RUNNING_MAX_TURN_DEG } from './services-rules.js';
import type { ServicesStubs } from './services-stubs.js';

/** The services themselves, with the stretches each runs over. */
export function servicesOut(startPart: ServicesStart, networkPart: ServicesNetwork, linesPart: ServicesLines, stubsPart: ServicesStubs) {
  const { byId } = startPart;
  const { capsAt, hubs, isChord, legsAt, otherEnd, partner, runsOn, slot, trackDeg, turnDeg } = networkPart;
  const { readLines } = linesPart;
  const { isSpareSide, paired, stubs, usedStub } = stubsPart;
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
  return { services };
}

export type ServicesOut = ReturnType<typeof servicesOut>;
