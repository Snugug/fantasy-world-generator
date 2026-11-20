import { groundElevationAt } from '../../src/terrain-ground.js';
import { findNearestCell } from '../../src/voronoi-geom.js';
import { isDryLandCell } from '../../src/road-graph.js';
import { haversineMeters, isSharedSegment, lonLatToMercatorNormalized, type Route, type WorldState } from '@fantasy-maps/core';

/** Measurements on the rail geometry the app draws (route `coordinates`) and on its cell steps. */

type Vec = [number, number];

export const railOf = (w: WorldState): Route[] => w.routes.filter((r) => r.medium === 'rail');

function mercatorPolyline(coords: ArrayLike<number>): Vec[] {
  const pts: Vec[] = [];
  for (let i = 0; i + 1 < coords.length; i += 2) pts.push(lonLatToMercatorNormalized(coords[i]!, coords[i + 1]!));
  return pts;
}

/** Unit tangent of `route` at `stationId`, pointing away from the station along the track. */
export function tangentAtStation(route: Route, stationId: number): Vec {
  const pts = mercatorPolyline(route.coordinates);
  if (route.fromSettlementId !== stationId) pts.reverse();
  const [x0, y0] = pts[0]!;
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i]![0] - x0;
    const dy = pts[i]![1] - y0;
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) return [dx / len, dy / len];
  }
  return [0, 0];
}

/** Degrees by which a train running in on tangent `a` and out on tangent `b` is turned (0 = straight on). */
export function deflectionDeg(a: Vec, b: Vec): number {
  const cos = Math.max(-1, Math.min(1, -(a[0] * b[0] + a[1] * b[1])));
  return (Math.acos(cos) * 180) / Math.PI;
}

export interface StationTrack {
  route: Route;
  tangent: Vec;
}

export function tracksByStation(rail: readonly Route[]): Map<number, StationTrack[]> {
  const out = new Map<number, StationTrack[]>();
  for (const route of rail) {
    for (const id of [route.fromSettlementId, route.toSettlementId]) {
      const list = out.get(id) ?? [];
      list.push({ route, tangent: tangentAtStation(route, id) });
      out.set(id, list);
    }
  }
  return out;
}

export interface ThroughRunning {
  /** Stations with exactly two tracks whose tangents turn more than `limitDeg`. */
  corners: string[];
  /** Ids of those stations, in the same order. */
  cornerIds: number[];
  /** Tracks, at stations with three or more, that no other track continues within `limitDeg`, by station id. */
  unpartnered: Map<number, string[]>;
  deadEnds: number[];
}

export function measureThroughRunning(w: WorldState, limitDeg: number): ThroughRunning {
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const corners: string[] = [];
  const cornerIds: number[] = [];
  const unpartnered = new Map<number, string[]>();
  const deadEnds: number[] = [];
  for (const [id, tracks] of tracksByStation(railOf(w))) {
    const name = byId.get(id)!.name;
    if (tracks.length === 1) {
      deadEnds.push(id);
    } else if (tracks.length === 2) {
      const turn = deflectionDeg(tracks[0]!.tangent, tracks[1]!.tangent);
      if (turn > limitDeg) {
        corners.push(`${name}: its two tracks turn ${turn.toFixed(1)}°`);
        cornerIds.push(id);
      }
    } else {
      for (let i = 0; i < tracks.length; i++) {
        let best = 180;
        for (let j = 0; j < tracks.length; j++) {
          if (i !== j) best = Math.min(best, deflectionDeg(tracks[i]!.tangent, tracks[j]!.tangent));
        }
        if (best > limitDeg) {
          const list = unpartnered.get(id) ?? [];
          list.push(`${name}: route ${tracks[i]!.route.id} has no onward track (nearest turns ${best.toFixed(1)}°)`);
          unpartnered.set(id, list);
        }
      }
    }
  }
  return { corners, cornerIds, unpartnered, deadEnds };
}

/**
 * Rail cell steps steeper than `ruling` that are not in a tunnel: the point of the route's drawn
 * line nearest the step's higher cell is not a point of any of the route's tunnel spans.
 */
export function stepsOverRulingGradientOutsideTunnels(w: WorldState, ruling: number): string[] {
  const { mesh, cells } = w;
  const R = w.meta.planetRadiusMeters;
  const out: string[] = [];
  for (const r of railOf(w)) {
    const spans = r.tunnelSpans ?? [];
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      const u = r.cellPath[i]!;
      let v = r.cellPath[i + 1]!;
      // A bridge (owner, 2026-11-19) spans a water cell straight: its grade is from the land before to the land after.
      if (!isDryLandCell(w, u)) continue;
      if (!isDryLandCell(w, v)) {
        if (i + 2 >= r.cellPath.length) continue;
        v = r.cellPath[i + 2]!;
      }
      const eu = cells.elevationMeters[u]!;
      const ev = cells.elevationMeters[v]!;
      const run = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
      const grade = Math.abs(ev - eu) / run;
      if (grade <= ruling) continue;
      const high = ev >= eu ? v : u;
      let nearest = 0;
      let best = Infinity;
      for (let k = 0; k < r.coordinates.length / 2; k++) {
        const d = haversineMeters(r.coordinates[2 * k]!, r.coordinates[2 * k + 1]!, mesh.cellLon[high]!, mesh.cellLat[high]!, R);
        if (d < best) {
          best = d;
          nearest = k;
        }
      }
      if (!spans.some(([a, b]) => nearest >= a - 1 && nearest <= b + 1)) {
        out.push(`route ${r.id} step ${u}→${v}: ${(grade * 100).toFixed(2)}% in the open`);
      }
    }
  }
  return out;
}

/**
 * The same rule on the line as drawn (owner, 2026-11-19: the drawn track is the railway). Walking
 * each route's drawn points, every time the line passes from one cell into another the grade
 * between the two cells' centres is at most `ruling`, or the line between the two centres has a
 * tunnel.
 * Track a chord stretch shares with another stretch is that stretch's and is not walked twice.
 */
export function drawnStepsOverRulingGradientOutsideTunnels(w: WorldState, ruling: number): string[] {
  const { mesh, cells } = w;
  const R = w.meta.planetRadiusMeters;
  const out: string[] = [];
  for (const r of railOf(w)) {
    const n = r.coordinates.length / 2;
    const along = [0];
    for (let k = 1; k < n; k++) along.push(along[k - 1]! + haversineMeters(r.coordinates[2 * k - 2]!, r.coordinates[2 * k - 1]!, r.coordinates[2 * k]!, r.coordinates[2 * k + 1]!, R));
    // Tunnels as stretches of the drawn line, metres along it.
    const tunnels = (r.tunnelSpans ?? []).map(([a, b]) => [along[Math.min(a, b)]!, along[Math.max(a, b)]!] as const);
    let prev = findNearestCell(mesh, r.coordinates[0]!, r.coordinates[1]!, r.cellPath[0]!);
    for (let k = 1; k < n; k++) {
      const c = findNearestCell(mesh, r.coordinates[2 * k]!, r.coordinates[2 * k + 1]!, prev);
      if (c === prev) continue;
      const u = prev;
      prev = c;
      if (isSharedSegment(r, k - 1)) continue;
      // A bridge's span over water is weighed on the cell path, land to land.
      if (!isDryLandCell(w, u) || !isDryLandCell(w, c)) continue;
      const run = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[c]!, mesh.cellLat[c]!, R);
      const grade = Math.abs(cells.elevationMeters[c]! - cells.elevationMeters[u]!) / Math.max(1, run);
      if (grade <= ruling) continue;
      // The step runs from one cell's centre to the other's, the line crossing between them half
      // way: it is built only with a tunnel somewhere on that part of the line (the open approach
      // to the portal climbs at the tunnel grade).
      const at = (along[k - 1]! + along[k]!) / 2;
      if (tunnels.some(([a, b]) => a < at + run / 2 && b > at - run / 2)) continue;
      out.push(`route ${r.id} drawn point ${k}: ${u}→${c} ${(grade * 100).toFixed(2)}% in the open`);
    }
  }
  return out;
}

/**
 * The line as drawn on the ground the map shows (owner, 2026-11-20: grades must be what is really
 * there): over any stretch of 2 to 30 km of a route's drawn line outside its tunnels and shared
 * track, the rise or fall, less `earthworksM` of cutting or embankment at each end, over the
 * stretch's length is at most `ruling`. Ground is sampled about every km along the line.
 */
export function drawnGradesOnGround(w: WorldState, ruling: number, earthworksM: number): string[] {
  const R = w.meta.planetRadiusMeters;
  const out: string[] = [];
  for (const r of railOf(w)) {
    const c = r.coordinates;
    const n = c.length / 2;
    const tunnels = r.tunnelSpans ?? [];
    const open = (k: number): boolean => !tunnels.some(([a, b]) => k >= Math.min(a, b) && k <= Math.max(a, b)) && !isSharedSegment(r, Math.min(k, n - 2));
    const h: number[] = [];
    const at: number[] = [];
    const ok: boolean[] = [];
    for (let k = 0; k < n; k++) {
      const steps = k === 0 ? 1 : Math.max(1, Math.ceil(haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R) / 1000));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const lon = k === 0 ? c[0]! : c[2 * k - 2]! + (c[2 * k]! - c[2 * k - 2]!) * t;
        const lat = k === 0 ? c[1]! : c[2 * k - 1]! + (c[2 * k + 1]! - c[2 * k - 1]!) * t;
        at.push(k === 0 ? 0 : at[at.length - 1]! + haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R) / steps);
        h.push(Math.max(0, groundElevationAt(w, lon, lat)));
        ok.push(k === 0 ? open(0) : open(k - 1) && open(k));
      }
    }
    let worst = 0;
    let where = '';
    for (let i = 0; i < h.length; i++) {
      if (!ok[i]) continue;
      for (let j = i + 1; j < h.length && ok[j]; j++) {
        const run = at[j]! - at[i]!;
        if (run > 30_000) break;
        if (run < 2000) continue;
        const g = Math.max(0, Math.abs(h[j]! - h[i]!) - 2 * earthworksM) / run;
        if (g > worst) (worst = g), (where = `${(at[i]! / 1000).toFixed(1)}–${(at[j]! / 1000).toFixed(1)} km, ${Math.round(h[i]!)}→${Math.round(h[j]!)} m`);
      }
    }
    if (worst > ruling) out.push(`route ${r.id} (${r.fromSettlementId}–${r.toSettlementId}): ${(worst * 100).toFixed(2)}% at ${where}`);
  }
  return out;
}

function properlyCross(a0: Vec, a1: Vec, b0: Vec, b1: Vec): boolean {
  if (Math.max(a0[0], a1[0]) < Math.min(b0[0], b1[0]) || Math.max(b0[0], b1[0]) < Math.min(a0[0], a1[0])) return false;
  if (Math.max(a0[1], a1[1]) < Math.min(b0[1], b1[1]) || Math.max(b0[1], b1[1]) < Math.min(a0[1], a1[1])) return false;
  const cross = (o: Vec, p: Vec, q: Vec): number => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a0, a1, b0);
  const d2 = cross(a0, a1, b1);
  const d3 = cross(b0, b1, a0);
  const d4 = cross(b0, b1, a1);
  const eps = 1e-12;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

/**
 * Places where rail geometry crosses itself or another route's. Two routes that share a station may
 * touch only at that station's point, which is an endpoint of both and so never a proper crossing.
 */
export function geometryCrossings(w: WorldState): string[] {
  const segs: Array<{ a: Vec; b: Vec; route: number; i: number }> = [];
  for (const r of railOf(w)) {
    const pts = mercatorPolyline(r.coordinates);
    for (let i = 0; i + 1 < pts.length; i++) {
      if (Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]) < 1e-9) continue;
      segs.push({ a: pts[i]!, b: pts[i + 1]!, route: r.id, i });
    }
  }
  segs.sort((p, q) => Math.min(p.a[0], p.b[0]) - Math.min(q.a[0], q.b[0]));
  const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!;
    const maxX = Math.max(s.a[0], s.b[0]);
    for (let j = i + 1; j < segs.length; j++) {
      const t = segs[j]!;
      if (Math.min(t.a[0], t.b[0]) > maxX) break;
      if (s.route === t.route && Math.abs(s.i - t.i) <= 1) continue;
      if (properlyCross(s.a, s.b, t.a, t.b)) out.push(`route ${s.route} segment ${s.i} crosses route ${t.route} segment ${t.i}`);
    }
  }
  return out;
}

/** Routes whose cell path visits a cell twice. */
export function routesRevisitingACell(w: WorldState): string[] {
  const out: string[] = [];
  for (const r of railOf(w)) {
    if (new Set(r.cellPath).size !== r.cellPath.length) out.push(`route ${r.id} visits a cell twice`);
  }
  return out;
}

/** Whether a reader can trace each line end to end at a glance: three measures of wandering track. */

const stationKm = (w: WorldState, a: number, b: number): number => {
  const sa = w.settlements.find((s) => s.id === a)!;
  const sb = w.settlements.find((s) => s.id === b)!;
  return haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, w.meta.planetRadiusMeters) / 1000;
};

const nameOf = (w: WorldState, id: number): string => w.settlements.find((s) => s.id === id)!.name;

/** Stretches between two consecutive stations longer than `limit` times the straight distance between them. */
export function windingStretches(w: WorldState, limit: number): string[] {
  const out: string[] = [];
  for (const r of railOf(w)) {
    const ratio = r.lengthMeters / 1000 / Math.max(1e-6, stationKm(w, r.fromSettlementId, r.toSettlementId));
    if (ratio > limit) out.push(`${nameOf(w, r.fromSettlementId)} – ${nameOf(w, r.toSettlementId)}: ${ratio.toFixed(2)} × straight`);
  }
  return out.sort();
}

function trackGraph(w: WorldState): Map<number, Set<number>> {
  const track = new Map<number, Set<number>>();
  const link = (u: number, v: number): void => {
    let s = track.get(u);
    if (!s) track.set(u, (s = new Set()));
    s.add(v);
  };
  for (const r of railOf(w)) {
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      link(r.cellPath[i]!, r.cellPath[i + 1]!);
      link(r.cellPath[i + 1]!, r.cellPath[i]!);
    }
  }
  return track;
}

function within(start: number, steps: number, neighbours: (c: number) => Iterable<number>): Set<number> {
  const seen = new Set<number>([start]);
  let frontier = [start];
  for (let i = 0; i < steps; i++) {
    const next: number[] = [];
    for (const c of frontier) {
      for (const nb of neighbours(c)) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        next.push(nb);
      }
    }
    frontier = next;
  }
  return seen;
}

/**
 * Near-parallel running: pairs of track cells within `nearCells` cells of each other on the mesh
 * that are more than `apartCells` cells apart along the track, neither within `nearCells` of a station.
 */
export function nearParallelRunning(w: WorldState, nearCells = 2, apartCells = 6): string[] {
  const { mesh } = w;
  const track = trackGraph(w);
  const meshNeighbours = function* (c: number): Iterable<number> {
    for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) yield mesh.cellNeighborIds[k]!;
  };
  const stationIds = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
  const byStations = new Set<number>();
  for (const s of w.settlements) {
    if (stationIds.has(s.id)) for (const c of within(s.cellId, nearCells, meshNeighbours)) byStations.add(c);
  }
  const out: string[] = [];
  for (const c of track.keys()) {
    if (byStations.has(c)) continue;
    const near = within(c, nearCells, meshNeighbours);
    const along = within(c, apartCells, (x) => track.get(x) ?? []);
    for (const o of near) {
      if (o > c && track.has(o) && !along.has(o) && !byStations.has(o)) out.push(`track cells ${c} and ${o}`);
    }
  }
  return out;
}

/**
 * Pairs of stations on one network less than `maxStraightKm` apart whose journey by rail is more
 * than `limit` times the straight distance.
 */
export function roundaboutNeighbours(w: WorldState, maxStraightKm: number, limit: number, focus?: (stationId: number) => boolean): string[] {
  const links = new Map<number, Array<[number, number]>>();
  const link = (a: number, b: number, km: number): void => {
    let l = links.get(a);
    if (!l) links.set(a, (l = []));
    l.push([b, km]);
  };
  for (const r of railOf(w)) {
    link(r.fromSettlementId, r.toSettlementId, r.lengthMeters / 1000);
    link(r.toSettlementId, r.fromSettlementId, r.lengthMeters / 1000);
  }
  const ids = [...links.keys()].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const best = new Map<number, number>([[ids[i]!, 0]]);
    const done = new Set<number>();
    for (;;) {
      let u = -1;
      let d = Infinity;
      for (const [id, km] of best) {
        if (!done.has(id) && km < d) {
          d = km;
          u = id;
        }
      }
      if (u < 0) break;
      done.add(u);
      for (const [v, km] of links.get(u)!) if ((best.get(v) ?? Infinity) > d + km) best.set(v, d + km);
    }
    for (let j = i + 1; j < ids.length; j++) {
      const byRail = best.get(ids[j]!);
      if (byRail === undefined || (focus && !(focus(ids[i]!) && focus(ids[j]!)))) continue;
      const straight = stationKm(w, ids[i]!, ids[j]!);
      if (straight < maxStraightKm && byRail / straight > limit) {
        out.push(`${nameOf(w, ids[i]!)} ~ ${nameOf(w, ids[j]!)}: ${Math.round(byRail)} km by rail, ${Math.round(straight)} km straight`);
      }
    }
  }
  return out;
}

/** A local plane around a point, km: x east, y north. */
function planeAround(w: WorldState, lon0: number, lat0: number): (lon: number, lat: number) => Vec {
  const R = w.meta.planetRadiusMeters / 1000;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  return (lon, lat) => [(((lon - lon0) * Math.PI) / 180) * R * cos, (((lat - lat0) * Math.PI) / 180) * R];
}

/** Rail distance, km, from station `from` to every station it reaches, over the stretches as drawn. */
function railKmFrom(rail: readonly Route[], from: number): Map<number, number> {
  const links = new Map<number, Array<[number, number]>>();
  for (const r of rail) {
    (links.get(r.fromSettlementId) ?? links.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, r.lengthMeters / 1000]);
    (links.get(r.toSettlementId) ?? links.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, r.lengthMeters / 1000]);
  }
  const best = new Map<number, number>([[from, 0]]);
  const done = new Set<number>();
  for (;;) {
    let u = -1;
    let d = Infinity;
    for (const [id, km] of best) if (!done.has(id) && km < d) (d = km), (u = id);
    if (u < 0) break;
    done.add(u);
    for (const [v, km] of links.get(u) ?? []) if ((best.get(v) ?? Infinity) > d + km) best.set(v, d + km);
  }
  return best;
}

/**
 * Local track density, the direct measure of spaghetti (rail round 5). Around every station, in a
 * disc of `radiusKm`: the track drawn inside the disc is at most `limit` times what joining the
 * disc's stations needs, which is the minimum spanning tree of the stations inside the disc with
 * each pair's distance measured along the actual lines (rail km), plus one line straight across the
 * disc (2 × radius), which a station on a through line has however few stations lie near it. A
 * through line with its calls, or a junction of three lines, is within the limit; five lines out
 * of one station, or a tangle of lines with few stations between them, is not.
 */
export function localTrackDensity(w: WorldState, radiusKm: number, limit: number): string[] {
  const rail = railOf(w);
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const stationIds = [...new Set(rail.flatMap((r) => [r.fromSettlementId, r.toSettlementId]))].sort((a, b) => a - b);
  const fromCache = new Map<number, Map<number, number>>();
  const railKm = (id: number): Map<number, number> => fromCache.get(id) ?? fromCache.set(id, railKmFrom(rail, id)).get(id)!;
  const out: string[] = [];
  for (const cid of stationIds) {
    const c = byId.get(cid)!;
    const xy = planeAround(w, c.lon, c.lat);
    const inside = stationIds.filter((id) => {
      const p = xy(byId.get(id)!.lon, byId.get(id)!.lat);
      return Math.hypot(p[0], p[1]) <= radiusKm;
    });
    let track = 0;
    for (const r of rail) {
      for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
        // Track is counted once: a chord stretch's run on another stretch's track is that stretch's.
        if (isSharedSegment(r, i / 2)) continue;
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
    // Prim over the stations inside, distances along the lines (pairs not joined by rail add nothing).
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
    const allowed = limit * (mst + 2 * radiusKm);
    if (track > allowed + 1e-6) {
      out.push(`${c.name}: ${Math.round(track)} km of track within ${radiusKm} km, ${inside.length} stations (allowed ${Math.round(allowed)} km)`);
    }
  }
  return out;
}

/**
 * Local track density with what a junction needs (rail round 5 fix 2, chosen against the labelled
 * fixtures in test/fixtures/rail-shapes). Around every station, in a disc of `radiusKm`: the track
 * drawn inside the disc is at most `limit` times what the disc needs, which is the minimum spanning
 * tree of the stations inside it, each pair's distance measured along the actual lines (rail km),
 * plus one radius for each track at the centre station (at least two: a through line crosses the
 * disc). A through line, a tangent three-way junction or a four-way crossing is within the limit;
 * lines wound round each other with few stations between them are not. `focus`, when given, picks
 * the centre stations weighed (a fixture cut from a world is weighed only where it is whole).
 */
export function junctionTrackDensity(w: WorldState, radiusKm: number, limit: number, focus?: (stationId: number) => boolean): string[] {
  const rail = railOf(w);
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const tracksAt = new Map<number, number>();
  for (const r of rail) for (const id of [r.fromSettlementId, r.toSettlementId]) tracksAt.set(id, (tracksAt.get(id) ?? 0) + 1);
  const stationIds = [...tracksAt.keys()].sort((a, b) => a - b);
  const fromCache = new Map<number, Map<number, number>>();
  const railKm = (id: number): Map<number, number> => fromCache.get(id) ?? fromCache.set(id, railKmFrom(rail, id)).get(id)!;
  const out: string[] = [];
  for (const cid of stationIds) {
    if (focus && !focus(cid)) continue;
    const c = byId.get(cid)!;
    const xy = planeAround(w, c.lon, c.lat);
    const inside = stationIds.filter((id) => {
      const p = xy(byId.get(id)!.lon, byId.get(id)!.lat);
      return Math.hypot(p[0], p[1]) <= radiusKm;
    });
    let track = 0;
    for (const r of rail) {
      for (let i = 0; i + 3 < r.coordinates.length; i += 2) {
        // Track is counted once: a chord stretch's run on another stretch's track is that stretch's.
        if (isSharedSegment(r, i / 2)) continue;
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
    const allowed = limit * (mst + radiusKm * Math.max(2, tracksAt.get(cid)!));
    if (track > allowed + 1e-6) {
      out.push(`${c.name}: ${Math.round(track)} km of track within ${radiusKm} km, ${inside.length} stations, ${tracksAt.get(cid)} tracks (allowed ${Math.round(allowed)} km)`);
    }
  }
  return out;
}

/** Cycles of the rail network, stations joined by stretches, shorter than `minKm` of track: one entry per stretch on such a cycle. */
export function shortRings(w: WorldState, minKm: number, focus?: (stationId: number) => boolean): string[] {
  const rail = railOf(w);
  const out: string[] = [];
  for (const r of rail) {
    if (focus && !(focus(r.fromSettlementId) && focus(r.toSettlementId))) continue;
    const others = rail.filter((o) => o !== r);
    const around = railKmFrom(others, r.fromSettlementId).get(r.toSettlementId);
    if (around === undefined) continue;
    const ring = around + r.lengthMeters / 1000;
    if (ring < minKm) out.push(`${nameOf(w, r.fromSettlementId)} – ${nameOf(w, r.toSettlementId)} is on a ring of ${Math.round(ring)} km`);
  }
  return out.sort();
}

/** Distance, km, from point p to segment ab in the plane. */
function pointSegmentKm(p: Vec, a: Vec, b: Vec): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const q = dx * dx + dy * dy;
  const t = q < 1e-12 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / q));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Least distance, km, from the point (lon, lat) to any drawn rail line. */
export function kmToRail(w: WorldState, lon: number, lat: number, rail: readonly Route[] = railOf(w)): number {
  const xy = planeAround(w, lon, lat);
  let best = Infinity;
  for (const r of rail) {
    let prev = xy(r.coordinates[0]!, r.coordinates[1]!);
    for (let i = 2; i + 1 < r.coordinates.length; i += 2) {
      const cur = xy(r.coordinates[i]!, r.coordinates[i + 1]!);
      best = Math.min(best, pointSegmentKm([0, 0], prev, cur));
      prev = cur;
    }
  }
  return best;
}

/** A seat (capital or provincial) or a town of `minPopulation` or more. */
export const isCallingPlace = (s: { administrativeTier: string; population: number }, minPopulation = 5_000): boolean =>
  s.administrativeTier === 'capital' || s.administrativeTier === 'provincial' || s.population >= minPopulation;

/** Seats and towns of 5,000 or more that are not stations and lie within `withinKm` of a drawn rail line. */
export function townsPassedBy(w: WorldState, withinKm: number): string[] {
  const rail = railOf(w);
  const stations = new Set(rail.flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
  const out: string[] = [];
  for (const s of w.settlements) {
    if (stations.has(s.id) || !isCallingPlace(s)) continue;
    const km = kmToRail(w, s.lon, s.lat, rail);
    if (km < withinKm) out.push(`${s.name} (${s.administrativeTier}, ${s.population}) is ${km.toFixed(1)} km from the line`);
  }
  return out.sort();
}

/**
 * Stations a train can reach from `from` without reversing: it leaves along any track, and at each
 * station runs on along a track that continues the one it came in on within `limitDeg`.
 */
export function reachableWithoutReversing(w: WorldState, from: number, limitDeg: number): Set<number> {
  const tracks = tracksByStation(railOf(w));
  const reached = new Set<number>([from]);
  const seen = new Set<string>();
  const queue: Array<{ at: number; via: Route }> = [];
  const depart = (station: number, route: Route): void => {
    const key = `${station}:${route.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const next = route.fromSettlementId === station ? route.toSettlementId : route.fromSettlementId;
    reached.add(next);
    queue.push({ at: next, via: route });
  };
  for (const t of tracks.get(from) ?? []) depart(from, t.route);
  for (let i = 0; i < queue.length; i++) {
    const { at, via } = queue[i]!;
    const list = tracks.get(at) ?? [];
    const inTangent = list.find((t) => t.route === via)!.tangent;
    for (const t of list) if (t.route !== via && deflectionDeg(inTangent, t.tangent) <= limitDeg) depart(at, t.route);
  }
  return reached;
}

/**
 * Stations under `maxStraightKm` apart that a train links without reversing (each station it passes
 * carries it straight on within `limitDeg`) and that are more than `limit` times that apart along
 * the shortest run between them, which may change trains at a central station or turn at an end
 * station as journeys do (owner, 2026-11-19): a line that wanders back on itself, a U or a lattice.
 * Stations a train can
 * only link by reversing at a junction (the tips of two branches) are not weighed: the road serves
 * them (owner ruling 2026-11-19).
 */
export function throughRunningDetours(w: WorldState, maxStraightKm: number, limit: number, limitDeg: number, focus?: (stationId: number) => boolean): string[] {
  const tracks = tracksByStation(railOf(w));
  const ids = [...tracks.keys()].sort((a, b) => a - b);
  const turnsAt = stationsTrainsTurnAt(w, tracks, limitDeg);
  const out: string[] = [];
  for (const from of ids) {
    // Pairs weighed: those a train links without reversing. Their distance: the shortest run, which
    // may change trains at a central station or turn at an end station (owner, 2026-11-19).
    const linked = runKm(tracks, from, limitDeg, () => false);
    const best = runKm(tracks, from, limitDeg, (at) => turnsAt.has(at));
    for (const [to] of linked) {
      if (to <= from || (focus && !(focus(from) && focus(to)))) continue;
      const byRail = best.get(to)!;
      const straight = stationKm(w, from, to);
      if (straight < maxStraightKm && byRail / straight > limit) {
        out.push(`${nameOf(w, from)} ~ ${nameOf(w, to)}: ${Math.round(byRail)} km by rail, ${Math.round(straight)} km straight`);
      }
    }
  }
  return out;
}

/**
 * Stations where a journey may turn back: central stations, where passengers change trains (a
 * capital, or a provincial seat or port town of 20,000 or more, the planner's major places), and end
 * stations, where trains reverse (no two of its tracks carry straight on within `limitDeg`).
 */
export function stationsTrainsTurnAt(w: WorldState, tracks: Map<number, StationTrack[]>, limitDeg: number): Set<number> {
  const ports = new Set<number>();
  for (const r of w.routes) if (r.medium === 'sea') ports.add(r.fromSettlementId).add(r.toSettlementId);
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const out = new Set<number>();
  for (const [id, list] of tracks) {
    const s = byId.get(id)!;
    const central = s.administrativeTier === 'capital' || (s.population >= 20_000 && (s.administrativeTier === 'provincial' || ports.has(id)));
    let through = false;
    for (let i = 0; i < list.length && !through; i++)
      for (let j = i + 1; j < list.length; j++) if (deflectionDeg(list[i]!.tangent, list[j]!.tangent) <= limitDeg) through = true;
    if (central || (list.length >= 2 && !through)) out.add(id);
  }
  return out;
}

/** Shortest run from `from` by rail km: straight on through stations within `limitDeg`, or any way on where `turns`. */
function runKm(tracks: Map<number, StationTrack[]>, from: number, limitDeg: number, turns: (at: number) => boolean): Map<number, number> {
  const best = new Map<number, number>();
  const seen = new Map<string, number>();
  const heap: Array<{ km: number; at: number; via: Route }> = [];
  const push = (km: number, at: number, via: Route): void => {
    const key = `${at}:${via.id}`;
    if ((seen.get(key) ?? Infinity) <= km) return;
    seen.set(key, km);
    heap.push({ km, at, via });
  };
  for (const t of tracks.get(from) ?? []) {
    const next = t.route.fromSettlementId === from ? t.route.toSettlementId : t.route.fromSettlementId;
    push(t.route.lengthMeters / 1000, next, t.route);
  }
  while (heap.length > 0) {
    let k = 0;
    for (let i = 1; i < heap.length; i++) if (heap[i]!.km < heap[k]!.km) k = i;
    const { km, at, via } = heap.splice(k, 1)[0]!;
    if ((seen.get(`${at}:${via.id}`) ?? Infinity) < km) continue;
    if (km < (best.get(at) ?? Infinity)) best.set(at, km);
    const list = tracks.get(at) ?? [];
    const inTangent = list.find((t) => t.route === via)!.tangent;
    const free = turns(at);
    for (const t of list) {
      if (t.route === via || (!free && deflectionDeg(inTangent, t.tangent) > limitDeg)) continue;
      const next = t.route.fromSettlementId === at ? t.route.toSettlementId : t.route.fromSettlementId;
      push(km + t.route.lengthMeters / 1000, next, t.route);
    }
  }
  return best;
}

/**
 * Lines that stop short of another: a station at the end of a line whose track, carried on past
 * it, heads within `coneDeg` of a station under `maxStraightKm` ahead that is more than `limit`
 * times that far by rail (or not joined at all on the same network). Round 5's lattice ended lines
 * pointing at others they never met (owner, 2026-11-19: still spaghetti); a fan of branches from a
 * hub ends pointing outward, with the other branches to the side.
 */
export function linesStoppingShort(w: WorldState, maxStraightKm: number, limit: number, coneDeg: number, focus?: (stationId: number) => boolean): string[] {
  const rail = railOf(w);
  const tracks = tracksByStation(rail);
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const links = new Map<number, Array<[number, number]>>();
  for (const r of rail) {
    for (const [a, b] of [[r.fromSettlementId, r.toSettlementId], [r.toSettlementId, r.fromSettlementId]] as const) {
      (links.get(a) ?? links.set(a, []).get(a)!).push([b, r.lengthMeters / 1000]);
    }
  }
  const R = w.meta.planetRadiusMeters / 1000;
  const out: string[] = [];
  for (const [id, list] of [...tracks].sort((p, q) => p[0] - q[0])) {
    if (list.length !== 1 || (focus && !focus(id))) continue;
    const me = byId.get(id)!;
    // The track's tangent at the station points along the track; carried on past the end is the other way.
    const ahead: Vec = [-list[0]!.tangent[0], -list[0]!.tangent[1]];
    const best = new Map<number, number>([[id, 0]]);
    const done = new Set<number>();
    for (;;) {
      let u = -1;
      let d = Infinity;
      for (const [k, km] of best) if (!done.has(k) && km < d) (d = km), (u = k);
      if (u < 0) break;
      done.add(u);
      for (const [v, km] of links.get(u) ?? []) if ((best.get(v) ?? Infinity) > d + km) best.set(v, d + km);
    }
    const cos = Math.cos((me.lat * Math.PI) / 180);
    for (const [o, byRail] of best) {
      if (o === id || (focus && !focus(o))) continue;
      const s = byId.get(o)!;
      const v: Vec = [(((s.lon - me.lon) * Math.PI) / 180) * R * cos, (((s.lat - me.lat) * Math.PI) / 180) * R];
      const straight = Math.hypot(v[0], v[1]);
      if (straight >= maxStraightKm || byRail <= limit * straight) continue;
      const offDeg = (Math.acos(Math.max(-1, Math.min(1, (ahead[0] * v[0] + ahead[1] * v[1]) / straight))) * 180) / Math.PI;
      if (offDeg <= coneDeg) {
        out.push(`${me.name} ends heading at ${s.name}: ${Math.round(straight)} km ahead, ${Math.round(byRail)} km by rail`);
      }
    }
  }
  return out;
}
