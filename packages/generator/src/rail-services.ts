import { haversineMeters, type RailService, type Route, type WorldState } from '@fantasy-maps/core';

/**
 * Train services read off the finished track (reports/Train service planning rules.md; owner
 * rulings 2026-11-19).
 *
 * A railway does not run one train per stretch of track, and it does not run one train over the
 * whole network: it runs a few services, each as far as its trains usefully go. Here:
 *  1. The movements each station allows: a train runs through from one stretch to another only
 *     where the drawn track lets it go on without reversing (a Y lets the stem reach either arm,
 *     not one arm the other; a triangle's chord is its own stretch). Trains reverse at end
 *     stations, where every track leaves on one side.
 *  2. Hubs, where a service may end: junctions, end stations, capitals and the biggest towns,
 *     ports, and stations where the track turns back on itself.
 *  3. Traffic: every pair of stations exchanges passengers by the gravity of their sizes over
 *     their rail distance, carried on the shortest through-running path between them (R4).
 *  4. Services, busiest uncovered track first, each run on through its stations along the busiest
 *     uncovered track ahead, over track that has a service already only as far as the next hub,
 *     up to the length cap (R15); no service is a part of another, and none calls at fewer than
 *     four stations unless the track allows no more (a branch's shuttle).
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
  /** Owner, 2026-11-19: no one- or two-stop services; a shorter one runs through onto the line it joins. */
  minStations: 4,
} as const;
/** A train runs through a station without reversing when its way out turns at most this far. */
export const THROUGH_RUNNING_MAX_TURN_DEG = 60;
/** Two ways on whose straightness (cosine) differs by less than this are a tie, settled by traffic. */
const STRAIGHTNESS_TIE = 0.05;
/** How far out a line's heading is read for its straightness, km (past the station throat). */
const HEADING_SIGHT_KM = 15;
/** A service ends rather than turn this much sharper than the straightest way on, degrees. */
const SHARP_TURN_MARGIN_DEG = 30;
/** Two services ending at one station whose lines carry straight on within this are joined, degrees. */
const JOIN_MAX_TURN_DEG = 45;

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

  // ---- 1. Movements. Each stretch leaves a station in the direction its drawn track leaves it.
  const out = new Map<number, Array<{ s: number; dir: [number, number]; far: [number, number] }>>();
  for (let i = 0; i < stretches.length; i++) {
    const st = stretches[i]!;
    for (const at of [st.a, st.b]) {
      const s = byId.get(at)!;
      (out.get(at) ?? out.set(at, []).get(at)!).push({ s: i, dir: leavingDirection(st.route.coordinates, s.lon, s.lat, 0.5), far: leavingDirection(st.route.coordinates, s.lon, s.lat, HEADING_SIGHT_KM) });
    }
  }
  const cosLimit = Math.cos(((180 - THROUGH_RUNNING_MAX_TURN_DEG) * Math.PI) / 180);
  /** Whether a train arriving over stretch `e` may leave `v` over stretch `f` without reversing. */
  const through = (v: number, e: number, f: number): boolean => {
    if (e === f) return false;
    const legs = out.get(v)!;
    const de = legs.find((l) => l.s === e)?.dir;
    const df = legs.find((l) => l.s === f)?.dir;
    if (!de || !df) return false;
    return de[0] * df[0] + de[1] * df[1] <= cosLimit;
  };
  const otherEnd = (i: number, v: number): number => (stretches[i]!.a === v ? stretches[i]!.b : stretches[i]!.a);

  // ---- 2. Hubs: where a service may end.
  const stationIds = [...out.keys()].sort((x, y) => x - y);
  const popOf = (id: number): number => Math.max(1, byId.get(id)!.population);
  const pops = stationIds.map(popOf).sort((x, y) => y - x);
  // The cities of the network: its biggest towns, about √n of them (R6's 2√n calls cover them twice over).
  const cityPop = pops[Math.min(pops.length - 1, Math.max(0, Math.round(Math.sqrt(pops.length)) - 1))]!;
  const isMajor = (id: number): boolean => byId.get(id)!.administrativeTier === 'capital' || popOf(id) >= cityPop;
  /** A line end: a station no train runs through, every track leaving it on the same side. */
  const isLineEnd = (id: number): boolean => {
    const legs = out.get(id)!;
    for (const x of legs) for (const y of legs) if (x.s < y.s && through(id, x.s, y.s)) return false;
    return true;
  };
  const hubs = new Set<number>();
  for (const id of stationIds) {
    const legs = out.get(id)!;
    if (legs.length !== 2) hubs.add(id);
    else if (!through(id, legs[0]!.s, legs[1]!.s)) hubs.add(id);
    else if (isMajor(id) || ports.has(id)) hubs.add(id);
  }

  // ---- 3. Traffic over the shortest through-running paths.
  const load = new Float64Array(stretches.length);
  for (const src of stationIds) {
    const { km, pred } = throughRunningPaths(src, out, stretches, through);
    for (const [dst, k] of km) {
      if (dst <= src) continue;
      const g = (popOf(src) * popOf(dst)) / Math.max(20, k.km) ** 2;
      for (let st = k.state; st !== -1; st = pred[st]!) load[st >> 1]! += g;
    }
  }
  // Each separate piece of network: its stations and its span, for the length caps (R15).
  const piece = new Map<number, number>();
  for (const id of stationIds) {
    if (piece.has(id)) continue;
    const stack = [id];
    piece.set(id, id);
    while (stack.length > 0) {
      const v = stack.pop()!;
      for (const l of out.get(v)!) {
        const u = otherEnd(l.s, v);
        if (!piece.has(u)) piece.set(u, id), stack.push(u);
      }
    }
  }
  const pieceStations = new Map<number, number>();
  const pieceSpan = new Map<number, number>();
  for (const id of stationIds) {
    const p = piece.get(id)!;
    pieceStations.set(p, (pieceStations.get(p) ?? 0) + 1);
  }
  // The span of a piece: the furthest two of its stations are apart as the crow flies.
  for (const a of stationIds)
    for (const b of stationIds) {
      if (b <= a || piece.get(a) !== piece.get(b)) continue;
      const sa = byId.get(a)!;
      const sb = byId.get(b)!;
      const p = piece.get(a)!;
      pieceSpan.set(p, Math.max(pieceSpan.get(p) ?? 0, haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, R) / 1000));
    }
  for (const id of stationIds) if (!pieceSpan.has(piece.get(id)!)) pieceSpan.set(piece.get(id)!, 0);
  /** R15: a service calls at no more than 2√n of its piece's n stations (and never more than 20), within 40% of its span. */
  const capsAt = (id: number): { stations: number; km: number } => {
    const p = piece.get(id)!;
    return {
      stations: Math.max(SERVICE_LENGTH_RULES.minStations, Math.min(SERVICE_LENGTH_RULES.maxStations, Math.round(2 * Math.sqrt(pieceStations.get(p)!)))),
      km: SERVICE_LENGTH_RULES.maxShareOfSpan * pieceSpan.get(p)!,
    };
  };
  const services: RailService[] = [];
  const serviceStretches: Array<Set<number>> = [];

  // ---- 4. Services, busiest uncovered track first. A service runs on through each station along
  // the busiest uncovered track it can run onto without reversing; where only track that has a
  // service already lies ahead, it runs on to the next hub (it ends where passengers can change,
  // never at a plain through station); it stops at the length cap (R15). Owner, 2026-11-19: no
  // one- or two-stop services but a branch's shuttle, and no service a part of another.
  // A stretch that passes one of the run's stations on the way (a triangle's chord passes its junction).
  const cellOfStation = new Map(stationIds.map((id) => [byId.get(id)!.cellId, id]));
  const passesRun = (f: number, run: ReadonlySet<number>): boolean => {
    const p = stretches[f]!.route.cellPath;
    for (let i = 1; i + 1 < p.length; i++) {
      const id = cellOfStation.get(p[i]!);
      if (id !== undefined && run.has(id)) return true;
    }
    return false;
  };
  const covered = new Set<number>();
  const order = stretches.map((_, i) => i).sort((x, y) => load[y]! - load[x]! || x - y);
  for (const seed of order) {
    if (covered.has(seed)) continue;
    const caps = capsAt(stretches[seed]!.a);
    const path = [seed];
    const ends: [number, number] = [stretches[seed]!.a, stretches[seed]!.b];
    const onRun = new Set(ends);
    let km = stretches[seed]!.km;
    // Whether each end is still growing, and whether it is running on over covered track to a hub.
    const open = [true, true];
    while (open[0] || open[1]) {
      // The better of the two ends grows first: the one with the busier way on.
      const next = ([0, 1] as const).map((side) => {
        if (!open[side]) return null;
        const v = ends[side];
        const e = side === 1 ? path[path.length - 1]! : path[0]!;
        const options = out
          .get(v)!
          .map((l) => l.s)
          // On through the station; a short service may also reverse at an end station (owner, 2026-11-19).
          .filter((f) => (through(v, e, f) || (f !== e && onRun.size < SERVICE_LENGTH_RULES.minStations && isLineEnd(v) && !passesRun(f, onRun))) && !onRun.has(otherEnd(f, v)) && !path.some((g) => passesRun(g, new Set([otherEnd(f, v)]))));
        // The straightest way on first (owner, 2026-11-19: a line carries straight on rather than
        // turning off where the track runs straight ahead), the busier on a near tie.
        const legs = out.get(v)!;
        // Straightness as the eye reads it: the line's heading some way out, past the station throat.
        const de = legs.find((l) => l.s === e)!.far;
        const straightness = (f: number): number => {
          const df = legs.find((l) => l.s === f)!.far;
          return -(de[0] * df[0] + de[1] * df[1]);
        };
        const byWayOn = (x: number, y: number): number => {
          const d = straightness(y) - straightness(x);
          return Math.abs(d) > STRAIGHTNESS_TIE ? d : load[y]! - load[x]! || x - y;
        };
        const fresh = options.filter((f) => !covered.has(f)).sort(byWayOn);
        // A service long enough ends here rather than turn off sharply where the track straight on
        // has its service already (that track's line carries on straight; the fresh track gets its own).
        if (fresh.length > 0 && onRun.size >= SERVICE_LENGTH_RULES.minStations) {
          const straightest = [...options].sort(byWayOn)[0]!;
          const defl = (f: number): number => Math.acos(Math.max(-1, Math.min(1, straightness(f)))) * (180 / Math.PI);
          if (straightest !== fresh[0] && defl(fresh[0]!) - defl(straightest) > SHARP_TURN_MARGIN_DEG) return null;
        }
        // Only covered track ahead: run on over it to the next hub, unless this end is a hub already
        // and the service is long enough (a shorter one runs on through to the line it joins).
        // A service still short of the minimum takes the straightest way on, whether or not it has a
        // service already (the fresh track gets its own).
        const short = onRun.size < SERVICE_LENGTH_RULES.minStations;
        const pick = short ? [...options].sort(byWayOn)[0] : (fresh[0] ?? (hubs.has(v) ? undefined : options.sort(byWayOn)[0]));
        if (pick === undefined) return null;
        // The caps keep a service off the whole of a big network; on a small piece they never cut
        // a service below the minimum.
        if (onRun.size + 1 > caps.stations || (onRun.size >= SERVICE_LENGTH_RULES.minStations && km + stretches[pick]!.km > caps.km)) return null;
        return { side, f: pick, v };
      });
      const steps = next.filter((x): x is { side: 0 | 1; f: number; v: number } => x !== null);
      for (const side of [0, 1] as const) if (!next[side]) open[side] = false;
      if (steps.length === 0) break;
      steps.sort((x, y) => load[y.f]! - load[x.f]!);
      const { side, f, v } = steps[0]!;
      if (side === 1) path.push(f);
      else path.unshift(f);
      ends[side] = otherEnd(f, v);
      onRun.add(ends[side]);
      km += stretches[f]!.km;
    }
    for (const f of path) covered.add(f);
    const stationsOfPath: number[] = [ends[0]];
    for (const f of path) stationsOfPath.push(otherEnd(f, stationsOfPath[stationsOfPath.length - 1]!));
    serviceStretches.push(new Set(path));
    services.push({ id: services.length, stationIds: stationsOfPath, routeIds: path.map((i) => stretches[i]!.route.id) });
  }
  // Two services ending at one station where one's line carries straight on into the other's are
  // one line (owner, 2026-11-19): joined, while the whole stays within the caps.
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i < services.length && !merged; i++) {
      for (let j = i + 1; j < services.length && !merged; j++) {
        const A = services[i]!;
        const B = services[j]!;
        for (const [ai, bi] of [[0, 0], [0, 1], [1, 0], [1, 1]] as const) {
          const aSt = ai === 0 ? A.stationIds[0]! : A.stationIds[A.stationIds.length - 1]!;
          const bSt = bi === 0 ? B.stationIds[0]! : B.stationIds[B.stationIds.length - 1]!;
          if (aSt !== bSt) continue;
          const aEnd = ai === 0 ? A.routeIds[0]! : A.routeIds[A.routeIds.length - 1]!;
          const bEnd = bi === 0 ? B.routeIds[0]! : B.routeIds[B.routeIds.length - 1]!;
          const ea = stretches.findIndex((x) => x.route.id === aEnd);
          const eb = stretches.findIndex((x) => x.route.id === bEnd);
          if (ea === eb || !through(aSt, ea, eb)) continue;
          const legs = out.get(aSt)!;
          const fa = legs.find((l) => l.s === ea)!.far;
          const fb = legs.find((l) => l.s === eb)!.far;
          const turn = 180 - Math.acos(Math.max(-1, Math.min(1, fa[0] * fb[0] + fa[1] * fb[1]))) * (180 / Math.PI);
          if (turn > JOIN_MAX_TURN_DEG) continue;
          const aIds = ai === 1 ? A.stationIds : [...A.stationIds].reverse();
          const aRoutes = ai === 1 ? A.routeIds : [...A.routeIds].reverse();
          const bIds = bi === 0 ? B.stationIds : [...B.stationIds].reverse();
          const bRoutes = bi === 0 ? B.routeIds : [...B.routeIds].reverse();
          const stationsJoined = [...aIds, ...bIds.slice(1)];
          if (new Set(stationsJoined).size !== stationsJoined.length) continue;
          const caps = capsAt(aSt);
          const km = [...aRoutes, ...bRoutes].reduce((t, id) => t + stretches.find((x) => x.route.id === id)!.km, 0);
          if (stationsJoined.length > caps.stations || km > caps.km) continue;
          services[i] = { id: A.id, stationIds: stationsJoined, routeIds: [...aRoutes, ...bRoutes] };
          serviceStretches[i] = new Set([...serviceStretches[i]!, ...serviceStretches[j]!]);
          services.splice(j, 1);
          serviceStretches.splice(j, 1);
          merged = true;
          break;
        }
      }
    }
  }
  // A service that runs only over track another runs over in full is the same trains.
  for (let i = services.length - 1; i >= 0; i--) {
    const mine = serviceStretches[i]!;
    if (serviceStretches.some((o, j) => j !== i && (o.size > mine.size || (o.size === mine.size && j < i)) && [...mine].every((x) => o.has(x)))) {
      services.splice(i, 1);
      serviceStretches.splice(i, 1);
    }
  }
  return services.map((sv, id) => ({ ...sv, id }));
}

/** Unit direction (east, north) in which the drawn track leaves the station at (lon, lat): its tangent there (as the planner's station axis and the tests read it). */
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

/**
 * Shortest through-running paths from `src`: the state is (stretch, direction) — `2·stretch + d`,
 * d = 0 when run from its `a` end — and a train may go on from a stretch only to one `through`
 * allows. Returns for each station reached its km and the state it was reached in, with `pred`.
 */
function throughRunningPaths(
  src: number,
  out: Map<number, Array<{ s: number; dir: [number, number]; far: [number, number] }>>,
  stretches: readonly Stretch[],
  through: (v: number, e: number, f: number) => boolean,
): { km: Map<number, { km: number; state: number }>; pred: Int32Array } {
  const dist = new Float64Array(stretches.length * 2).fill(Infinity);
  const pred = new Int32Array(stretches.length * 2).fill(-1);
  const heap: Array<[number, number]> = [];
  const push = (d: number, st: number): void => {
    heap.push([d, st]);
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1;
      if (heap[p]![0] <= heap[i]![0]) break;
      [heap[p], heap[i]] = [heap[i]!, heap[p]!];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      for (let i = 0; ; ) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i]!, heap[m]!];
        i = m;
      }
    }
    return top;
  };
  for (const l of out.get(src) ?? []) {
    const st = 2 * l.s + (stretches[l.s]!.a === src ? 0 : 1);
    dist[st] = stretches[l.s]!.km;
    push(dist[st]!, st);
  }
  const km = new Map<number, { km: number; state: number }>([[src, { km: 0, state: -1 }]]);
  while (heap.length > 0) {
    const [d, st] = pop();
    if (d > dist[st]!) continue;
    const s = st >> 1;
    const v = (st & 1) === 0 ? stretches[s]!.b : stretches[s]!.a;
    const best = km.get(v);
    if (!best || d < best.km) km.set(v, { km: d, state: st });
    for (const l of out.get(v)!) {
      if (!through(v, s, l.s)) continue;
      const ns = 2 * l.s + (stretches[l.s]!.a === v ? 0 : 1);
      const nd = d + stretches[l.s]!.km;
      if (nd < dist[ns]!) {
        dist[ns] = nd;
        pred[ns] = st;
        push(nd, ns);
      }
    }
  }
  return { km, pred };
}
