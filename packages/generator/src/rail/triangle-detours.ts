// Journeys a junction without its chord would send far round.
import { detAsin, detCos, detSin } from '../det-math.js';
import type { DetourLimits } from './triangle-chords.js';
import type { Route, WorldState } from '@fantasy-maps/core';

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
