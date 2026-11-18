import { haversineMeters, lonLatToMercatorNormalized, type Route, type WorldState } from '@fantasy-maps/core';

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
  /** Tracks, at stations with three or more, that no other track continues within `limitDeg`, by station id. */
  unpartnered: Map<number, string[]>;
  deadEnds: number[];
}

export function measureThroughRunning(w: WorldState, limitDeg: number): ThroughRunning {
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const corners: string[] = [];
  const unpartnered = new Map<number, string[]>();
  const deadEnds: number[] = [];
  for (const [id, tracks] of tracksByStation(railOf(w))) {
    const name = byId.get(id)!.name;
    if (tracks.length === 1) {
      deadEnds.push(id);
    } else if (tracks.length === 2) {
      const turn = deflectionDeg(tracks[0]!.tangent, tracks[1]!.tangent);
      if (turn > limitDeg) corners.push(`${name}: its two tracks turn ${turn.toFixed(1)}°`);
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
  return { corners, unpartnered, deadEnds };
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
      const v = r.cellPath[i + 1]!;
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
export function roundaboutNeighbours(w: WorldState, maxStraightKm: number, limit: number): string[] {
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
      if (byRail === undefined) continue;
      const straight = stationKm(w, ids[i]!, ids[j]!);
      if (straight < maxStraightKm && byRail / straight > limit) {
        out.push(`${nameOf(w, ids[i]!)} ~ ${nameOf(w, ids[j]!)}: ${Math.round(byRail)} km by rail, ${Math.round(straight)} km straight`);
      }
    }
  }
  return out;
}
