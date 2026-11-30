import type { Line, ServicesLines } from './services-lines.js';
import type { ServicesNetwork, ServicesStart } from './services-network.js';
import { SERVICE_LENGTH_RULES, THROUGH_RUNNING_MAX_TURN_DEG } from './services-rules.js';

export interface Link {
  a: number;
  b: number;
  km: number;
  stations: number[];
  stretches: number[];
}
/** Short lines run on to a place worth running to. */
export function servicesStubs(startPart: ServicesStart, networkPart: ServicesNetwork, linesPart: ServicesLines) {
  const { stretches } = startPart;
  const { capsAt, chordIsWayOn, deadEndsBesideChord, isChord, legsAt, otherEnd, partner, slot, trackDeg, turnDeg } = networkPart;
  const { readLines } = linesPart;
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
  return { isSpareSide, paired, stubs, usedStub };
}

export type ServicesStubs = ReturnType<typeof servicesStubs>;
