// Stations near each other and far round by the drawn track, and line ends that stop short.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { coordinateMeters, type DrawnReadings, type FarRoundLimits, settlementsById, tangentAt, type Track } from './drawn-readings.js';
import type { Route, WorldState } from '@fantasy-maps/core';

/**
 * Pairs of stations a train links without reversing on the drawn track that are further apart by
 * rail than the near (under neighbourKm, neighbourDetour times) or far (under farKm, farDetour times)
 * limits, the shortest run changing at central stations or turning at end stations (owner ruling
 * 2026-11-19), keyed `a~b` with a < b. The reading the rail tests make (rail-geometry.ts
 * throughRunningDetours), so the planner can check its drawn network the same way.
 */
export function drawnFarRoundPairs(state: WorldState, rail: ReadonlyArray<Route>, ports: ReadonlySet<number>, limits: FarRoundLimits, kept?: DrawnReadings): Set<string> {
  const R = state.meta.planetRadiusMeters;
  const byId = settlementsById(state, kept);
  const tracks = new Map<number, Track[]>();
  const tangentOf = (route: Route, id: number): [number, number] => {
    // (At a route from a station back to itself the tangent read is the from end's, as `tangentAt` reads it.)
    if (!kept) return tangentAt(route, id);
    let both = kept.tangents.get(route.coordinates);
    if (!both) {
      // Read as from each end, whatever the route's stations: the from end's, then the to end's.
      const c = route.coordinates;
      const asFrom = tangentAt({ coordinates: c, fromSettlementId: 0, toSettlementId: 1 } as Route, 0);
      const asTo = tangentAt({ coordinates: c, fromSettlementId: 0, toSettlementId: 1 } as Route, 1);
      kept.tangents.set(c, (both = [asFrom, asTo]));
    }
    return route.fromSettlementId === id ? both[0] : both[1];
  };
  const noTracks: Track[] = [];
  const noTangent: [number, number] = [0, 0];
  // Length as drawn (a route's lengthMeters is set once the network is built).
  const routeKm = (r: Route): number => {
    if (r.lengthMeters !== undefined) return r.lengthMeters / 1000;
    const c = r.coordinates;
    let v = kept?.kmByPiece.get(c);
    if (v === undefined) {
      v = 0;
      for (let i = 2; i < c.length; i += 2) v += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, R) / 1000;
      kept?.kmByPiece.set(c, v);
    }
    return v;
  };
  for (let ri = 0; ri < rail.length; ri++) {
    const route = rail[ri]!;
    const km = routeKm(route);
    const fromId = route.fromSettlementId;
    const toId = route.toSettlementId;
    const tFrom = tangentOf(route, fromId);
    const tTo = fromId === toId ? tFrom : tangentOf(route, toId);
    const fwd: Track = { route, tangent: tFrom, to: toId, km, slot: ri * 2, next: noTracks, inTangent: tTo };
    const rev: Track = { route, tangent: tTo, to: fromId, km, slot: fromId === toId ? ri * 2 : ri * 2 + 1, next: noTracks, inTangent: tFrom };
    (tracks.get(fromId) ?? tracks.set(fromId, []).get(fromId)!).push(fwd);
    (tracks.get(toId) ?? tracks.set(toId, []).get(toId)!).push(rev);
  }
  // Straight on within throughDeg: the tangents out of the station are within that of opposite.
  const carryCos = detCos((limits.throughDeg * Math.PI) / 180);
  const carries = (a: [number, number], b: [number, number]): boolean => -(a[0] * b[0] + a[1] * b[1]) >= carryCos;
  const turnsAt = new Set<number>();
  for (const [id, list] of tracks) {
    for (let i = 0; i < list.length; i++) list[i]!.next = tracks.get(list[i]!.to)!;
    const s = byId.get(id)!;
    const central = s.administrativeTier === 'capital' || (s.population >= limits.majorPopulation && (s.administrativeTier === 'provincial' || ports.has(id)));
    let through = false;
    for (let i = 0; i < list.length && !through; i++) for (let j = i + 1; j < list.length; j++) if (carries(list[i]!.tangent, list[j]!.tangent)) through = true;
    if (central || (list.length >= 2 && !through)) turnsAt.add(id);
  }
  const seen = new Float64Array(rail.length * 2);
  const stateKm: number[] = [];
  const stateTrack: Track[] = [];
  const heap = new MinHeap();
  const run = (from: number, turns: boolean): Map<number, number> => {
    const best = new Map<number, number>();
    seen.fill(Infinity);
    stateKm.length = 0;
    stateTrack.length = 0;
    heap.clear();
    for (const t of tracks.get(from) ?? noTracks) {
      const k = t.km;
      if (seen[t.slot]! <= k) continue;
      seen[t.slot] = k;
      stateKm.push(k);
      stateTrack.push(t);
      heap.push(stateKm.length - 1, k);
    }
    for (let id = heap.popId(); id >= 0; id = heap.popId()) {
      const k = stateKm[id]!;
      const arrived = stateTrack[id]!;
      if (seen[arrived.slot]! < k) continue;
      const at = arrived.to;
      const had = best.get(at);
      if (k < (had === undefined ? Infinity : had)) best.set(at, k);
      const via = arrived.route;
      const inTangent = arrived.inTangent;
      const turn = turns && turnsAt.has(at);
      const list = arrived.next;
      for (let i = 0; i < list.length; i++) {
        const t = list[i]!;
        if (t.route === via || (!turn && !carries(inTangent, t.tangent))) continue;
        const nk = k + t.km;
        if (seen[t.slot]! <= nk) continue;
        seen[t.slot] = nk;
        stateKm.push(nk);
        stateTrack.push(t);
        heap.push(stateKm.length - 1, nk);
      }
    }
    return best;
  };
  const straightBetween = (from: number, to: number, a: { lon: number; lat: number }, b: { lon: number; lat: number }): number => {
    if (kept && from >= 0 && to < 0x4000000 && Number.isInteger(from) && Number.isInteger(to)) {
      const key = from * 0x4000000 + to;
      let straight = kept.straightKm.get(key);
      if (straight === undefined) kept.straightKm.set(key, (straight = haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 1000));
      return straight;
    }
    return haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 1000;
  };
  const overLimit = (straight: number, byRail: number): boolean =>
    (straight < limits.neighbourKm && byRail / straight > limits.neighbourDetour) ||
    (straight < limits.farKm && byRail / straight > limits.farDetour);
  const out = new Set<string>();
  for (const from of [...tracks.keys()].sort((a, b) => a - b)) {
    const linked = run(from, false);
    const a = byId.get(from)!;
    // `run(from, true)` never exceeds `linked`: run it only if some station in `linked` exceeds a limit.
    let best: Map<number, number> | null = null;
    for (const [to, linkedKm] of linked) {
      if (to <= from) continue;
      const straight = straightBetween(from, to, a, byId.get(to)!);
      if (!overLimit(straight, linkedKm)) continue;
      best ??= run(from, true);
      if (overLimit(straight, best.get(to)!)) out.add(`${from}~${to}`);
    }
  }
  return out;
}

/**
 * Ends of lines on the drawn track pointed (within `coneDeg` of the track carried on past the end) at
 * a station under `maxKm` ahead that is more than `detour` times that far by rail, keyed `end>station`.
 * The reading the rail tests make (rail-geometry.ts linesStoppingShort).
 */
export function drawnStopShortEnds(state: WorldState, rail: ReadonlyArray<Route>, maxKm: number, detour: number, coneDeg: number, kept?: DrawnReadings): Set<string> {
  const R = state.meta.planetRadiusMeters / 1000;
  const byId = settlementsById(state, kept);
  const count = new Map<number, Route[]>();
  const links = new Map<number, Array<[number, number]>>();
  const lengthKm = (r: Route): number => {
    if (r.lengthMeters !== undefined) return r.lengthMeters / 1000;
    return coordinateMeters(r, state.meta.planetRadiusMeters, kept) / 1000;
  };
  for (const r of rail) {
    const km = lengthKm(r);
    for (const [a, b] of [
      [r.fromSettlementId, r.toSettlementId],
      [r.toSettlementId, r.fromSettlementId],
    ] as const) {
      (links.get(a) ?? links.set(a, []).get(a)!).push([b, km]);
      (count.get(a) ?? count.set(a, []).get(a)!).push(r);
    }
  }
  const coneCos = detCos((coneDeg * Math.PI) / 180);
  const out = new Set<string>();
  for (const [id, list] of [...count].sort((p, q) => p[0] - q[0])) {
    if (list.length !== 1) continue;
    const me = byId.get(id)!;
    const t = tangentAt(list[0]!, id);
    // Carried on past the end, north up: the tangent is in Mercator (y grows southward) and `v` below
    // is east/north km, so y changes sign (Zelia's line, heading north-north-west, read as heading
    // south-south-west at Yarrosamelv).
    const ahead: [number, number] = [-t[0], t[1]];
    const best = new Map<number, number>([[id, 0]]);
    const heap = new MinHeap();
    heap.push(id, 0);
    while (heap.size > 0) {
      const { id: u } = heap.pop()!;
      const d = best.get(u)!;
      for (const [v, km] of links.get(u) ?? []) {
        if ((best.get(v) ?? Infinity) > d + km) {
          best.set(v, d + km);
          heap.push(v, d + km);
        }
      }
    }
    const cos = detCos((me.lat * Math.PI) / 180);
    for (const [o, byRail] of best) {
      if (o === id) continue;
      const s = byId.get(o)!;
      const v: [number, number] = [(((s.lon - me.lon) * Math.PI) / 180) * R * cos, (((s.lat - me.lat) * Math.PI) / 180) * R];
      const straight = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
      if (straight >= maxKm || byRail <= detour * straight) continue;
      if ((ahead[0] * v[0] + ahead[1] * v[1]) / straight >= coneCos) out.add(`${id}>${o}`);
    }
  }
  return out;
}

/** Rail km from `from` to every station reachable over `rail`. */
export function railLinksOf(rail: ReadonlyArray<Route>, kmOf: (r: Route) => number): Map<number, Array<[number, number]>> {
  const links = new Map<number, Array<[number, number]>>();
  for (const r of rail) {
    const km = kmOf(r);
    (links.get(r.fromSettlementId) ?? links.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, km]);
    (links.get(r.toSettlementId) ?? links.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, km]);
  }
  return links;
}
