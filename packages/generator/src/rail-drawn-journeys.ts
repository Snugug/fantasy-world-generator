import { DEFAULT_TRAVEL_SPEEDS_KMH, type Route, type WorldState } from '@fantasy-maps/core';
import { haversineMeters, lonLatToMercatorNormalized } from './det-geo.js';
import { detCos } from './det-math.js';
import { MinHeap } from './min-heap.js';

/** Unit tangent of `route` at `stationId` as drawn, pointing away from the station (Mercator). */
function tangentAt(route: Route, stationId: number): [number, number] {
  const c = route.coordinates;
  const n = c.length / 2;
  const fwd = route.fromSettlementId === stationId;
  const at = (k: number): [number, number] => {
    const i = fwd ? k : n - 1 - k;
    return lonLatToMercatorNormalized(c[2 * i]!, c[2 * i + 1]!);
  };
  const [x0, y0] = at(0);
  for (let k = 1; k < n; k++) {
    const [x, y] = at(k);
    const len = Math.sqrt((x - x0) ** 2 + (y - y0) ** 2);
    if (len > 1e-9) return [(x - x0) / len, (y - y0) / len];
  }
  return [0, 0];
}

interface Track {
  route: Route;
  tangent: [number, number];
  /** The station at the route's other end. */
  to: number;
  /** Length of the route as drawn, km. */
  km: number;
  /** Index of the state "arrived at `to` over this route" (one per `to` and route id). */
  slot: number;
  /** The tracks at `to`. */
  next: Track[];
  /** The tangent this route has at `to`. */
  inTangent: [number, number];
}

/**
 * What the readings below work out about routes and settlements that does not change while both stay
 * as they are, kept from one reading to the next. Whoever makes one must drop it before any route's
 * coordinates or any settlement's place changes (the planner makes one for the plans of one network).
 */
export interface DrawnReadings {
  /** Metres along a route's coordinates, by the coordinates. */
  meters: WeakMap<object, number>;
  /** Kilometres along a route's coordinates, summed piece by piece in km, by the coordinates. */
  kmByPiece: WeakMap<object, number>;
  /** A route's tangents at its two ends (from end, to end), by the coordinates. */
  tangents: WeakMap<object, [[number, number], [number, number]]>;
  /** Straight kilometres between two settlements, by `a * 2^26 + b` (whole ids from 0 to under 2^26; others are not kept). */
  straightKm: Map<number, number>;
  /** The settlements by id. */
  byId: Map<number, WorldState['settlements'][number]> | null;
}

export function createDrawnReadings(): DrawnReadings {
  return { meters: new WeakMap(), kmByPiece: new WeakMap(), tangents: new WeakMap(), straightKm: new Map(), byId: null };
}

function settlementsById(state: WorldState, kept?: DrawnReadings): Map<number, WorldState['settlements'][number]> {
  if (!kept) return new Map(state.settlements.map((s) => [s.id, s]));
  return (kept.byId ??= new Map(state.settlements.map((s) => [s.id, s])));
}

/** Metres along `r`'s coordinates. */
function coordinateMeters(r: Route, R: number, kept?: DrawnReadings): number {
  const c = r.coordinates;
  if (kept) {
    const had = kept.meters.get(c);
    if (had !== undefined) return had;
  }
  let m = 0;
  for (let i = 2; i < c.length; i += 2) m += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, R);
  kept?.meters.set(c, m);
  return m;
}

export interface FarRoundLimits {
  neighbourKm: number;
  neighbourDetour: number;
  farKm: number;
  farDetour: number;
  /** A train runs straight on through a station within this, degrees (the drawn-line limit). */
  throughDeg: number;
  majorPopulation: number;
}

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
  for (const route of rail) {
    for (const id of [route.fromSettlementId, route.toSettlementId]) {
      (tracks.get(id) ?? tracks.set(id, []).get(id)!).push({
        route,
        tangent: tangentOf(route, id),
        to: route.fromSettlementId === id ? route.toSettlementId : route.fromSettlementId,
        km: 0,
        slot: 0,
        next: noTracks,
        inTangent: noTangent,
      });
    }
  }
  // Straight on within throughDeg: the tangents out of the station are within that of opposite.
  const carryCos = detCos((limits.throughDeg * Math.PI) / 180);
  const carries = (a: [number, number], b: [number, number]): boolean => -(a[0] * b[0] + a[1] * b[1]) >= carryCos;
  const turnsAt = new Set<number>();
  for (const [id, list] of tracks) {
    const s = byId.get(id)!;
    const central = s.administrativeTier === 'capital' || (s.population >= limits.majorPopulation && (s.administrativeTier === 'provincial' || ports.has(id)));
    let through = false;
    for (let i = 0; i < list.length && !through; i++) for (let j = i + 1; j < list.length; j++) if (carries(list[i]!.tangent, list[j]!.tangent)) through = true;
    if (central || (list.length >= 2 && !through)) turnsAt.add(id);
  }
  // Length as drawn (a route's lengthMeters is set once the network is built).
  const kmOf = new Map<Route, number>();
  const km = (r: Route): number => {
    let v = kmOf.get(r);
    if (v === undefined) {
      if (r.lengthMeters !== undefined) v = r.lengthMeters / 1000;
      else {
        const c = r.coordinates;
        v = kept?.kmByPiece.get(c);
        if (v === undefined) {
          v = 0;
          for (let i = 2; i < c.length; i += 2) v += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, R) / 1000;
          kept?.kmByPiece.set(c, v);
        }
      }
      kmOf.set(r, v);
    }
    return v;
  };
  // A search state is "arrived at a station over a route" (by station and route id): each track
  // leads to one, numbered here so a search keeps its states in arrays.
  const slotOf = new Map<string, number>();
  for (const list of tracks.values()) {
    for (const t of list) {
      t.km = km(t.route);
      const key = `${t.to}:${t.route.id}`;
      let slot = slotOf.get(key);
      if (slot === undefined) slotOf.set(key, (slot = slotOf.size));
      t.slot = slot;
      t.next = tracks.get(t.to)!;
      const via = t.route;
      t.inTangent = t.next.find((x) => x.route === via)!.tangent;
    }
  }
  const seen = new Float64Array(slotOf.size);
  const stateKm: number[] = [];
  const stateTrack: Track[] = [];
  const run = (from: number, turns: boolean): Map<number, number> => {
    const best = new Map<number, number>();
    seen.fill(Infinity);
    stateKm.length = 0;
    stateTrack.length = 0;
    const heap = new MinHeap();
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
  const out = new Set<string>();
  for (const from of [...tracks.keys()].sort((a, b) => a - b)) {
    const linked = run(from, false);
    const best = run(from, true);
    const a = byId.get(from)!;
    for (const [to] of linked) {
      if (to <= from) continue;
      const b = byId.get(to)!;
      let straight: number | undefined;
      if (kept && from >= 0 && to < 0x4000000 && Number.isInteger(from) && Number.isInteger(to)) {
        const key = from * 0x4000000 + to;
        straight = kept.straightKm.get(key);
        if (straight === undefined) kept.straightKm.set(key, (straight = haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 1000));
      } else straight = haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 1000;
      const byRail = best.get(to)!;
      if ((straight < limits.neighbourKm && byRail / straight > limits.neighbourDetour) || (straight < limits.farKm && byRail / straight > limits.farDetour)) out.add(`${from}~${to}`);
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
function railLinksOf(rail: ReadonlyArray<Route>, kmOf: (r: Route) => number): Map<number, Array<[number, number]>> {
  const links = new Map<number, Array<[number, number]>>();
  for (const r of rail) {
    const km = kmOf(r);
    (links.get(r.fromSettlementId) ?? links.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, km]);
    (links.get(r.toSettlementId) ?? links.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, km]);
  }
  return links;
}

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

/**
 * Rail stretches (as `a:b` station ids, a < b) on the fastest journey of none of `pairs` made faster
 * than by road and water alone, over `routes` (land, water and rail) at the default speeds (owner
 * ruling 2026-11-19: rail is judged by travel time with the roads and the water).
 */
export function drawnIdleRailStretches(state: WorldState, routes: ReadonlyArray<Route>, pairs: ReadonlyArray<{ a: number; b: number }>, kept?: DrawnReadings): Set<string> {
  const R = state.meta.planetRadiusMeters;
  const speed = (r: Route): number | null => {
    const mode = r.medium === 'land' ? r.surface : r.medium === 'sea' || r.medium === 'river' || r.medium === 'rail' ? r.medium : null;
    return mode && mode in DEFAULT_TRAVEL_SPEEDS_KMH ? DEFAULT_TRAVEL_SPEEDS_KMH[mode as keyof typeof DEFAULT_TRAVEL_SPEEDS_KMH] : null;
  };
  const usable: Route[] = [];
  const usableHours: number[] = [];
  for (const r of routes) {
    if (r.toRuralSiteId !== undefined) continue;
    const v = speed(r);
    if (v === null || r.fromSettlementId === r.toSettlementId) continue;
    usableHours.push(coordinateMeters(r, R, kept) / 1000 / v);
    usable.push(r);
  }
  // The places the routes join, numbered in the order of their ids (so the searches below, which
  // take equal times in id order, take them in the same order by number).
  const placeIds: number[] = [];
  {
    const seen = new Set<number>();
    for (const r of usable) {
      for (const id of [r.fromSettlementId, r.toSettlementId]) {
        if (!seen.has(id)) {
          seen.add(id);
          placeIds.push(id);
        }
      }
    }
    placeIds.sort((x, y) => x - y);
  }
  const n = placeIds.length;
  const placeOf = new Map<number, number>();
  for (let i = 0; i < n; i++) placeOf.set(placeIds[i]!, i);
  const fromPlace = new Int32Array(usable.length);
  const toPlace = new Int32Array(usable.length);
  for (let k = 0; k < usable.length; k++) {
    fromPlace[k] = placeOf.get(usable[k]!.fromSettlementId)!;
    toPlace[k] = placeOf.get(usable[k]!.toSettlementId)!;
  }
  /** For each place, its routes in the order given: the place at the other end and the route's index in `usable`. */
  interface Adjacency {
    start: Int32Array;
    to: Int32Array;
    route: Int32Array;
  }
  const adjOf = (rail: boolean): Adjacency => {
    const start = new Int32Array(n + 1);
    for (let k = 0; k < usable.length; k++) {
      if (!rail && usable[k]!.medium === 'rail') continue;
      start[fromPlace[k]! + 1]!++;
      start[toPlace[k]! + 1]!++;
    }
    for (let i = 0; i < n; i++) start[i + 1] = start[i + 1]! + start[i]!;
    const fill = start.slice(0, n);
    const to = new Int32Array(start[n]!);
    const route = new Int32Array(start[n]!);
    for (let k = 0; k < usable.length; k++) {
      if (!rail && usable[k]!.medium === 'rail') continue;
      const a = fromPlace[k]!;
      const b = toPlace[k]!;
      to[fill[a]!] = b;
      route[fill[a]!++] = k;
      to[fill[b]!] = a;
      route[fill[b]!++] = k;
    }
    return { start, to, route };
  };
  const all = adjOf(true);
  const noRail = adjOf(false);
  const done = new Uint8Array(n);
  /** Fills `hours` (Infinity: not reached) and `via` (the route taken into each place, by index) from place `from`. */
  const fastest = (adj: Adjacency, from: number, hours: Float64Array, via: Int32Array): void => {
    hours.fill(Infinity);
    done.fill(0);
    hours[from] = 0;
    const heap = new MinHeap();
    heap.push(from, 0);
    for (let u = heap.popId(); u >= 0; u = heap.popId()) {
      if (done[u] === 1) continue;
      done[u] = 1;
      const h = hours[u]!;
      const end = adj.start[u + 1]!;
      for (let e = adj.start[u]!; e < end; e++) {
        const v = adj.to[e]!;
        const k = adj.route[e]!;
        const nh = h + usableHours[k]!;
        if (nh < hours[v]! - 1e-9) {
          hours[v] = nh;
          via[v] = k;
          heap.push(v, nh);
        }
      }
    }
  };
  const used = new Set<Route>();
  const bySource = new Map<number, number[]>();
  for (const p of pairs) (bySource.get(p.a) ?? bySource.set(p.a, []).get(p.a)!).push(p.b);
  const withHours = new Float64Array(n);
  const withVia = new Int32Array(n);
  const withoutHours = new Float64Array(n);
  const withoutVia = new Int32Array(n);
  for (const [aId, targets] of bySource) {
    // A place no route joins reaches nothing.
    const a = placeOf.get(aId);
    if (a === undefined) continue;
    fastest(all, a, withHours, withVia);
    fastest(noRail, a, withoutHours, withoutVia);
    for (const bId of targets) {
      const b = placeOf.get(bId);
      if (b === undefined) continue;
      const h = withHours[b]!;
      if (h === Infinity || !(h < withoutHours[b]! - 1e-9)) continue;
      let at = b;
      for (let guard = 0; at !== a && guard < 10_000; guard++) {
        const k = withVia[at]!;
        if (usable[k]!.medium === 'rail') used.add(usable[k]!);
        at = fromPlace[k] === at ? toPlace[k]! : fromPlace[k]!;
      }
    }
  }
  const idle = new Set<string>();
  for (const r of usable) if (r.medium === 'rail' && !used.has(r)) idle.add(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
  return idle;
}
