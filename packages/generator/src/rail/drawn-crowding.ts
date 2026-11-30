// Stations crowded by drawn track, bad line ends, and capitals left apart.
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { railLinksOf } from './drawn-far-round.js';
import { coordinateMeters, type DrawnReadings, settlementsById } from './drawn-readings.js';
import type { Route, WorldState } from '@fantasy-maps/core';

function railKmFrom(links: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>, from: number): Map<number, number> {
  const best = new Map<number, number>([[from, 0]]);
  const heap = new MinHeap();
  heap.push(from, 0);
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
  return best;
}

/**
 * Stations around which there is more track than the stations there and their own tracks need: within
 * `radiusKm`, more than `limit` times the rail tree joining the stations inside plus `radiusKm` per
 * track (at least two), keyed `crowd:station`. Track of routes `skip` leaves out is not counted. The
 * reading the rail tests make (rail-geometry.ts junctionTrackDensity).
 */
export function drawnCrowded(state: WorldState, rail: ReadonlyArray<Route>, radiusKm: number, limit: number, skip: (r: Route) => boolean, kept?: DrawnReadings): Set<string> {
  const Rk = state.meta.planetRadiusMeters / 1000;
  const byId = settlementsById(state, kept);
  const kmOf = (r: Route): number => {
    if (r.lengthMeters !== undefined) return r.lengthMeters / 1000;
    return coordinateMeters(r, state.meta.planetRadiusMeters, kept) / 1000;
  };
  const tracksAt = new Map<number, number>();
  for (const r of rail) for (const id of [r.fromSettlementId, r.toSettlementId]) tracksAt.set(id, (tracksAt.get(id) ?? 0) + 1);
  const ids = [...tracksAt.keys()].sort((a, b) => a - b);
  const cache = new Map<number, Map<number, number>>();
  let links: Map<number, Array<[number, number]>> | null = null;
  const railKm = (id: number): Map<number, number> => cache.get(id) ?? cache.set(id, railKmFrom((links ??= railLinksOf(rail, kmOf)), id)).get(id)!;
  const shared = (r: Route, i: number): boolean => (r.sharedSpans ?? []).some(([a, b]) => i >= Math.min(a, b) && i < Math.max(a, b));
  // Each counted route's box (lon, lat): a route whose box lies clear of a station's circle has no track in it.
  const counted = rail.filter((r) => !skip(r));
  const boxes = new Float64Array(counted.length * 4);
  counted.forEach((r, k) => {
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    const cs = r.coordinates;
    for (let i = 0; i + 1 < cs.length; i += 2) {
      if (cs[i]! < minLon) minLon = cs[i]!;
      if (cs[i]! > maxLon) maxLon = cs[i]!;
      if (cs[i + 1]! < minLat) minLat = cs[i + 1]!;
      if (cs[i + 1]! > maxLat) maxLat = cs[i + 1]!;
    }
    boxes.set([minLon, maxLon, minLat, maxLat], k * 4);
  });
  // Clear by a margin, so no piece left out could have counted.
  const reachKm = radiusKm * 1.01 + 1;
  const out = new Set<string>();
  for (const cid of ids) {
    const c = byId.get(cid)!;
    const cos = detCos((c.lat * Math.PI) / 180);
    const xy = (lon: number, lat: number): [number, number] => [(((lon - c.lon) * Math.PI) / 180) * Rk * cos, (((lat - c.lat) * Math.PI) / 180) * Rk];
    const inside = ids.filter((id) => {
      const p = xy(byId.get(id)!.lon, byId.get(id)!.lat);
      return Math.sqrt(p[0] * p[0] + p[1] * p[1]) <= radiusKm;
    });
    let track = 0;
    for (let k = 0; k < counted.length; k++) {
      const r = counted[k]!;
      {
        const lo = xy(boxes[k * 4]!, boxes[k * 4 + 2]!);
        const hi = xy(boxes[k * 4 + 1]!, boxes[k * 4 + 3]!);
        const gapX = lo[0] > 0 ? lo[0] : hi[0] < 0 ? -hi[0] : 0;
        const gapY = lo[1] > 0 ? lo[1] : hi[1] < 0 ? -hi[1] : 0;
        if (gapX > reachKm || gapY > reachKm || gapX * gapX + gapY * gapY > reachKm * reachKm) continue;
      }
      for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
        if (shared(r, i / 2)) continue;
        const a = xy(r.coordinates[i]!, r.coordinates[i + 1]!);
        const b = xy(r.coordinates[i + 2]!, r.coordinates[i + 3]!);
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const qa = dx * dx + dy * dy;
        if (qa < 1e-12) continue;
        const qb = 2 * (a[0] * dx + a[1] * dy);
        const qc = a[0] * a[0] + a[1] * a[1] - radiusKm * radiusKm;
        const disc = qb * qb - 4 * qa * qc;
        if (disc <= 0) continue;
        const t0 = Math.max(0, (-qb - Math.sqrt(disc)) / (2 * qa));
        const t1 = Math.min(1, (-qb + Math.sqrt(disc)) / (2 * qa));
        if (t1 > t0) track += Math.sqrt(qa) * (t1 - t0);
      }
    }
    let mst = 0;
    const inTree = new Set<number>([inside[0]!]);
    const best = new Map<number, number>();
    let last = inside[0]!;
    while (inTree.size < inside.length) {
      const fromLast = railKm(last);
      for (const id of inside) if (!inTree.has(id)) best.set(id, Math.min(best.get(id) ?? Infinity, fromLast.get(id) ?? Infinity));
      let next = -1;
      let d = Infinity;
      for (const id of inside) if (!inTree.has(id) && (next < 0 || best.get(id)! < d)) (next = id), (d = best.get(id)!);
      if (Number.isFinite(d)) mst += d;
      inTree.add(next);
      last = next;
    }
    if (track > limit * (mst + radiusKm * Math.max(2, tracksAt.get(cid)!)) + 1e-6) out.add(`crowd:${cid}`);
  }
  return out;
}

/** Ends of lines at a place a line may not end at (not a capital, provincial seat, bulk exporter or port town), keyed `end:station`. */
export function drawnBadEnds(state: WorldState, rail: ReadonlyArray<Route>, ports: ReadonlySet<number>, exporters: ReadonlySet<number>, bulkLineStations: ReadonlySet<number>): Set<string> {
  const byId = new Map(state.settlements.map((s) => [s.id, s]));
  const count = new Map<number, number>();
  for (const r of rail) for (const id of [r.fromSettlementId, r.toSettlementId]) count.set(id, (count.get(id) ?? 0) + 1);
  const out = new Set<string>();
  for (const [id, n] of count) {
    if (n !== 1) continue;
    const s = byId.get(id)!;
    const ok = s.administrativeTier === 'capital' || s.administrativeTier === 'provincial' || exporters.has(id) || (ports.has(id) && (s.administrativeTier !== 'none' || bulkLineStations.has(id)));
    if (!ok) out.add(`end:${id}`);
  }
  return out;
}

/** Capitals of bordering polities (`borders`, keyed `p:q:land` with p < q) both with rail and on different pieces of the network, keyed `apart:p~q`. */
export function drawnCapitalsApart(state: WorldState, rail: ReadonlyArray<Route>, borders: ReadonlySet<string>, landOf: ArrayLike<number>): Set<string> {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const stations = new Set<number>();
  for (const r of rail) {
    stations.add(r.fromSettlementId).add(r.toSettlementId);
    const a = find(r.fromSettlementId);
    const b = find(r.toSettlementId);
    if (a !== b) parent.set(a, b);
  }
  const capitalOf = new Map<number, (typeof state.settlements)[number]>();
  for (const s of state.settlements) if (s.administrativeTier === 'capital') capitalOf.set(s.polityId, s);
  const out = new Set<string>();
  for (const key of [...borders].sort()) {
    const [p, q, land] = key.split(':').map(Number) as [number, number, number];
    const a = capitalOf.get(p);
    const b = capitalOf.get(q);
    if (!a || !b || landOf[a.cellId] !== land || landOf[b.cellId] !== land || !stations.has(a.id) || !stations.has(b.id)) continue;
    if (find(a.id) !== find(b.id)) out.add(`apart:${a.id}~${b.id}`);
  }
  return out;
}
