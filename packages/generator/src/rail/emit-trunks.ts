import { haversineMeters } from '../det-geo.js';
import { detCos, detSin } from '../det-math.js';
import { THROUGH_RUNNING_MAX_TURN_DEG } from '../rail-services.js';
import { findNearestCell, getSharedVoronoiEdge } from '../voronoi-geom.js';
import type { EmitRailArgs } from './emit-args.js';
import type { EmitChains } from './emit-chains.js';
import { STATION_OFF_CENTRE_SHARE, STATION_SIGHT_CELLS } from './rules.js';
import type { Route, Settlement } from '@fantasy-maps/core';

/** Where each station stands on its track, and the trunk a branch leaves at a junction. */
export function emitTrunks(args: EmitRailArgs, chainsPart: EmitChains) {
  const { existingPinnedRailRoutes, railGraph, settlementByCell, startRouteId } = args;
  const { chains, mesh, meta, sideOfStart } = chainsPart;
  // A line runs through a town where it runs straightest, not through its exact centre (owner,
  // 2026-11-23: "instead of trying to get the trains to pass through the exact center of a city, just
  // make sure they pass through the bounds of the city in a logical place"). At a station two of whose
  // tracks leave by opposite ends (a station with just those two), the station point is the point of the straight chord between those
  // tracks STATION_SIGHT_CELLS cells out nearest the town's centre, at most STATION_OFF_CENTRE_SHARE of
  // the town's radius from it (the radius the city layout gives a town of its population). Every
  // stretch there is laid from that point, so the tracks still meet. Ends of lines and stations on
  // pinned track keep the centre.
  const stationPoint = new Map<number, [number, number]>();
  {
    const pinnedAt = new Set<number>();
    for (const r of existingPinnedRailRoutes) for (const c of r.cellPath) if (settlementByCell.has(c)) pinnedAt.add(c);
    const ways = new Map<number, Array<{ first: number; sight: number }>>();
    for (const ch of chains) {
      const k = Math.min(STATION_SIGHT_CELLS, ch.cells.length - 1);
      (ways.get(ch.u) ?? ways.set(ch.u, []).get(ch.u)!).push({ first: ch.cells[1]!, sight: ch.cells[k]! });
      (ways.get(ch.v) ?? ways.set(ch.v, []).get(ch.v)!).push({ first: ch.cells[ch.cells.length - 2]!, sight: ch.cells[ch.cells.length - 1 - k]! });
    }
    for (const [station, list] of ways) {
      if (list.length !== 2 || pinnedAt.has(station) || !railGraph.stationAxis.has(station)) continue;
      const st = settlementByCell.get(station)!;
      const cl = detCos((st.lat * Math.PI) / 180);
      const m = (Math.PI / 180) * meta.planetRadiusMeters;
      const xy = (c: number): [number, number] => [(mesh.cellLon[c]! - st.lon) * cl * m, (mesh.cellLat[c]! - st.lat) * m];
      let best: [number, number, number, number] | null = null;
      let bestCos = Infinity;
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i]!;
          const b = list[j]!;
          if (sideOfStart(station, a.first) === sideOfStart(station, b.first)) continue;
          const [ax, ay] = xy(a.sight);
          const [bx, by] = xy(b.sight);
          const c = (ax * bx + ay * by) / Math.max(1e-9, Math.hypot(ax, ay) * Math.hypot(bx, by));
          if (c < bestCos) (bestCos = c), (best = [ax, ay, bx, by]);
        }
      if (!best || bestCos > -detCos((THROUGH_RUNNING_MAX_TURN_DEG * Math.PI) / 180)) continue;
      const [ax, ay, bx, by] = best;
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
      let px = ax + t * dx;
      let py = ay + t * dy;
      const townR = Math.max(160, Math.sqrt(((Math.max(500, st.population) / 3_200) * 1_000_000) / Math.PI));
      const off = Math.hypot(px, py);
      const maxOff = STATION_OFF_CENTRE_SHARE * townR;
      if (off < 1) continue;
      if (off > maxOff) (px *= maxOff / off), (py *= maxOff / off);
      // Keep the shifted station point strictly inside its own Voronoi cell so both track throats stay valid.
      for (let shrink = 0; shrink < 8; shrink++) {
        const candLon = st.lon + px / (cl * m);
        const candLat = st.lat + py / m;
        if (findNearestCell(mesh, candLon, candLat, station) === station) {
          stationPoint.set(station, [candLon, candLat]);
          break;
        }
        px *= 0.5;
        py *= 0.5;
      }
    }
  }
  const emittedPairs = new Set<string>();
  for (const r of existingPinnedRailRoutes) {
    emittedPairs.add(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
  }
  const out: Route[] = [];
  const nextId = { now: startRouteId };
  /** The route laid over each piece of track (by edge key), as an index into `out`. */
  const edgeRoute = new Map<number, number>();
  /**
   * Where a stretch leaves (or joins) a route already laid at junction cell `junction`, reached from
   * station `from` at one end of that route: the route's points from the station to the junction
   * point (the middle of its run through the junction cell), its tunnels there, and the direction it
   * runs on beyond the junction (away from the station).
   */
  /**
   * A branch may part from the track anywhere from beyond its station's platforms (still in the
   * station's cell) through the junction cell: lines from other sides meet the track just outside the station and run in on it (research,
   * Rail curvature and station alignment: the York pattern; owner, 2026-11-22: a sweeping junction).
   */
  const JUNCTION_FROM_STATION_M = 1500;
  /** Lengths a branch may run beside the track it leaves before curving away, longest first, m. */
  const JUNCTION_THROATS_M = [2500, 1200, 400];
  const onTrunk = (
    trunk: Route,
    from: Settlement,
    junction: number,
    offCell: number,
    choice = 0,
  ): { coords: Float32Array; tunnels: Array<[number, number]>; at: [number, number]; dir: [number, number]; insertAt: number } | null => {
    const c = trunk.coordinates;
    const n = c.length / 2;
    const forward = trunk.fromSettlementId === from.id;
    if (!forward && trunk.toSettlementId !== from.id) return null;
    const idx = (k: number): number => (forward ? k : n - 1 - k);
    const ptAt = (k: number): [number, number] => [c[2 * idx(k)]!, c[2 * idx(k) + 1]!];
    // The track's run through the junction cell: its drawn line sampled about every 500 m (a straight
    // piece may cross a cell with no point of its own inside it), as (segment, share along it).
    const samples: Array<{ seg: number; t: number; x: number; y: number }> = [];
    let hint = junction;
    let inside = false;
    for (let k = 0; k + 1 < n && !(inside && samples.length > 0 && hint !== junction); k++) {
      const [x0, y0] = ptAt(k);
      const [x1, y1] = ptAt(k + 1);
      const steps = Math.max(1, Math.ceil(haversineMeters(x0, y0, x1, y1, meta.planetRadiusMeters) / 500));
      for (let s2 = 0; s2 < steps; s2++) {
        const t = s2 / steps;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        hint = findNearestCell(mesh, x, y, hint);
        if (hint === junction) {
          inside = true;
          if (k >= 1 || t > 0) samples.push({ seg: k, t, x, y });
        } else if (inside) break;
        else if (hint !== from.cellId) samples.length = 0; // the junction cell is not the station's neighbour on the track
        else if (hint === from.cellId && (k >= 1 || t > 0) && haversineMeters(ptAt(0)[0], ptAt(0)[1], x, y, meta.planetRadiusMeters) >= JUNCTION_FROM_STATION_M) samples.push({ seg: k, t, x, y });
      }
    }
    // The drawn track may cut the corner of the junction cell and never enter it: then the branch
    // leaves where the track passes closest by, within the cell's own reach of its centre.
    if (samples.length === 0) {
      const jx = mesh.cellLon[junction]!;
      const jy = mesh.cellLat[junction]!;
      let reach = 0;
      for (let q = mesh.cellVertexOffsets[junction]!; q < mesh.cellVertexOffsets[junction + 1]!; q++) {
        const v = mesh.cellVertexIds[q]!;
        reach = Math.max(reach, haversineMeters(jx, jy, mesh.vertexLon[v]!, mesh.vertexLat[v]!, meta.planetRadiusMeters));
      }
      let near = false;
      for (let k = 0; k + 1 < n; k++) {
        const [x0, y0] = ptAt(k);
        const [x1, y1] = ptAt(k + 1);
        const steps = Math.max(1, Math.ceil(haversineMeters(x0, y0, x1, y1, meta.planetRadiusMeters) / 500));
        let left = false;
        for (let s2 = 0; s2 < steps; s2++) {
          const t = s2 / steps;
          const x = x0 + (x1 - x0) * t;
          const y = y0 + (y1 - y0) * t;
          if ((k >= 1 || t > 0) && haversineMeters(jx, jy, x, y, meta.planetRadiusMeters) <= reach) {
            near = true;
            samples.push({ seg: k, t, x, y });
          } else if (near) left = true;
        }
        if (left) break;
      }
    }
    if (samples.length === 0) return null;
    /** The way the track runs on from a point on segment `seg` (away from the station), read about a km on. */
    const runOn = (seg: number, x: number, y: number): [number, number] => {
      let jj = seg + 1;
      while (jj < n - 1 && haversineMeters(x, y, ptAt(jj)[0], ptAt(jj)[1], meta.planetRadiusMeters) < 1000) jj++;
      const ex = (ptAt(jj)[0] - x) * detCos((y * Math.PI) / 180);
      const ey = ptAt(jj)[1] - y;
      const l = Math.sqrt(ex * ex + ey * ey);
      return l > 0 ? [ex / l, ey / l] : [1, 0];
    };
    // The junction point: the first point of the track's run through the junction cell from which
    // the branch's way off (the edge into its next cell) lies ahead, within the station limit, so
    // the branch runs on from the junction and never doubles back to it.
    const edge = getSharedVoronoiEdge(mesh, junction, offCell);
    const gx = edge ? edge.midpoint[0] : mesh.cellLon[offCell]!;
    const gy = edge ? edge.midpoint[1] : mesh.cellLat[offCell]!;
    // Candidates in order: the point the branch turns least from (a sharp turn off the track is a
    // hook, owner 2026-11-22: "an almost exact 90 degree turn where Pakanaskia meets the line"),
    // nearer the station first among points within a few degrees of it.
    const scored = samples.map((sm, k) => {
      const ex = (gx - sm.x) * detCos((sm.y * Math.PI) / 180);
      const ey = gy - sm.y;
      const l = Math.sqrt(ex * ex + ey * ey);
      const d = runOn(sm.seg, sm.x, sm.y);
      return { k, cos: l > 0 ? (ex * d[0] + ey * d[1]) / l : -2 };
    });
    const bestCos = Math.max(...scored.map((x) => x.cos));
    const near = (x: { cos: number }): boolean => x.cos >= bestCos - 0.02;
    const order = [...scored.filter(near).sort((a, b) => a.k - b.k), ...scored.filter((x) => !near(x)).sort((a, b) => b.cos - a.cos || a.k - b.k)];
    if (choice >= order.length) return null;
    const at = samples[order[choice]!.k]!;
    // The shared run: the track's points from the station up to the junction point.
    const shared: number[] = [];
    for (let k = 0; k <= at.seg; k++) shared.push(ptAt(k)[0], ptAt(k)[1]);
    if (at.t > 0) shared.push(Math.fround(at.x), Math.fround(at.y));
    const pts = Float32Array.from(shared);
    const lastIdx = pts.length / 2 - 1;
    const tunnels: Array<[number, number]> = [];
    for (const [a, b] of trunk.tunnelSpans ?? []) {
      const ka = forward ? a : n - 1 - b;
      const kb = forward ? b : n - 1 - a;
      if (kb <= Math.min(at.seg, lastIdx)) tunnels.push([ka, kb]);
    }
    // A branch leaves the track at a turnout of about 5° (1 in 8 to 1 in 12; research, Rail curvature and
    // station alignment), turned towards the side its way off lies on: it parts from the track at once.
    const along = runOn(at.seg, at.x, at.y);
    const ox = (gx - at.x) * detCos((at.y * Math.PI) / 180);
    const oy = gy - at.y;
    const side = along[0] * oy - along[1] * ox >= 0 ? 1 : -1;
    const turn = (5 * Math.PI) / 180;
    const [cs, sn] = [detCos(turn), side * detSin(turn)];
    const dir: [number, number] = [along[0] * cs - along[1] * sn, along[0] * sn + along[1] * cs];
    // Where the junction point lies inside a piece of the track, the track gains it as a point of its
    // own (index in the track's stored order), so both lines share it exactly.
    const insertAt = at.t > 0 ? (forward ? at.seg + 1 : n - 1 - at.seg) : -1;
    return { coords: pts, tunnels, at: [pts[2 * lastIdx]!, pts[2 * lastIdx + 1]!], dir, insertAt };
  };
  return { JUNCTION_THROATS_M, edgeRoute, emittedPairs, nextId, onTrunk, out, stationPoint };
}

export type EmitTrunks = ReturnType<typeof emitTrunks>;
