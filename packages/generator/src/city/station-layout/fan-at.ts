import type { Pt } from '../geom-helpers.js';
import type { LayoutStationOnceLayPlatformTracks } from './lay-platform-tracks.js';
import {
  divergeLength,
  ladderToes,
  MAX_DRAWN_SIDINGS,
  type StationRect,
  type StationTrackRole,
  TRACK_HALF_WIDTH_M,
} from './station-layout.js';
import { engineLengthFor, goodsTrainLengthFor, tripTrainLengthFor } from '@fantasy-maps/core';

export interface EndFan {
  /** Per lane index: its toe distance out from the zone edge, its running line y. */
  toe: Map<number, { toe: number; runY: number }>;
  /** Running line y → innermost toe (where it stops if no lane continues it). */
  innermost: Map<number, number>;
  /** Lane continuing each running line straight. */
  straight: Map<number, number>;
  fan: number;
}
/** Part of `layoutStationOnce`: `toWorld`, `rects`, `addTrack`, `EndFan`, `fanAt`, `leadReach` and what goes with them. */
export function layoutStationOnceFanAt(layPlatformTracksPart: LayoutStationOnceLayPlatformTracks) {
  const {
    L, N, boxes, d, doubleAt, goods, hub, isWater, l, ladderGap, lanes, params, runYsAt, tracksOut, u, zoneA, zoneB,
  } = layPlatformTracksPart;
  const toWorld = (s: number, y: number): Pt => [hub[0] + u[0] * s + l[0] * y, hub[1] + u[1] * s + l[1] * y];
  const rects: StationRect[] = [];
  const addTrack = (role: StationTrackRole, local: Array<[number, number]>): number => {
    if (local.length < 2) return -1;
    let s0 = Infinity;
    let s1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const [s, y] of local) {
      if (s < s0) s0 = s;
      if (s > s1) s1 = s;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    // A curving freight branch's box would take in the ground inside its curve (the building was
    // pushed half a kilometre off): it is kept clear by its own line in the footprint instead.
    if (role !== 'goods-branch') rects.push([s0, s1, y0 - TRACK_HALF_WIDTH_M, y1 + TRACK_HALF_WIDTH_M]);
    return tracksOut.push({ role, pts: local.map(([s, y]) => toWorld(s, y)) }) - 1;
  };
  const fanAt = (end: 'a' | 'b'): EndFan => {
    const res: EndFan = { toe: new Map(), innermost: new Map(), straight: new Map(), fan: 0 };
    const conn = lanes.map((ln, i) => ({ ln, i })).filter(({ ln }) => (end === 'a' ? ln.connA : ln.connB));
    const groups: Array<{ runY: number; dir: 1 | -1; members: Array<{ i: number; delta: number }> }> = [];
    const double = doubleAt[end];
    for (const ry of runYsAt(end)) {
      groups.push({ runY: ry, dir: 1, members: [] });
      groups.push({ runY: ry, dir: -1, members: [] });
    }
    for (const { ln, i } of conn) {
      let runY: number;
      if (double) runY = ln.y >= 0 ? d / 2 : -d / 2;
      else runY = 0;
      const delta = ln.y - runY;
      if (Math.abs(delta) < 0.05) {
        if (!res.straight.has(runY)) {
          res.straight.set(runY, i);
          continue;
        }
      }
      const dir: 1 | -1 = delta >= 0 ? 1 : -1;
      groups.find((g) => g.runY === runY && g.dir === dir)!.members.push({ i, delta: Math.abs(delta) < 0.05 ? 0.05 * dir : delta });
    }
    let stagger = 0;
    for (const g of groups) {
      if (g.members.length === 0) continue;
      g.members.sort((p, q) => Math.abs(p.delta) - Math.abs(q.delta));
      const toes = ladderToes(g.members.map((m) => Math.abs(m.delta)), N, ladderGap, stagger);
      stagger += ladderGap / 2;
      g.members.forEach((m, k) => {
        res.toe.set(m.i, { toe: toes[k]!, runY: g.runY });
        const cur = res.innermost.get(g.runY);
        if (cur === undefined || toes[k]! < cur) res.innermost.set(g.runY, toes[k]!);
        if (toes[k]! > res.fan) res.fan = toes[k]!;
      });
    }
    return res;
  };
  // ---- Goods placement (its lead and headshunt must lie inside the throat end at their end).
  const leadReach = { a: 0, b: 0 };
  /** The outermost track on `side` that runs out to `end` (a bay or loop ending short of it cannot carry a lead). */
  const outerOn = (side: 1 | -1, end?: 'a' | 'b'): { y: number; lane: number } => {
    let best = -Infinity;
    let lane = -1;
    for (let i = 0; i < lanes.length; i++) {
      const ln = lanes[i]!;
      if (end && !(end === 'a' ? ln.connA : ln.connB)) continue;
      const v = ln.y * side;
      if (v > best) {
        best = v;
        lane = i;
      }
    }
    return { y: best, lane };
  };
  const extentOn = (side: 1 | -1): number => {
    let e = 0;
    for (const ln of lanes) e = Math.max(e, (ln.y - TRACK_HALF_WIDTH_M) * side, (ln.y + TRACK_HALF_WIDTH_M) * side);
    for (const bx of boxes) e = Math.max(e, bx.y0 * side, bx.y1 * side);
    return e;
  };
  // Between pairs of sidings: a loading bank and a cart road (12 m).
  const roadW = 12;
  const sidingOffset = (j: number): number => j * d + Math.floor(j / 2) * roadW;
  const yardLen = Math.max(60, L);
  /** Whether a rectangle in station coordinates is on dry land (sampled every 12 m, edges and inside; the whole footprint is checked again once laid out). */
  const rectDry = (s0: number, s1: number, y0: number, y1: number, margin: number): boolean => {
    const ns = Math.max(1, Math.ceil(Math.abs(s1 - s0) / 12));
    const ny = Math.max(1, Math.ceil(Math.abs(y1 - y0) / 12));
    for (let i = 0; i <= ns; i++) {
      for (let j = 0; j <= ny; j++) {
        const p = toWorld(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
        if (isWater(p[0], p[1], margin)) return false;
      }
    }
    return true;
  };
  // A separate goods station: a freight branch from the station to a depot (rule 9 of the plan).
  const goodsLayout: { now: 'none' | 'yard' | 'depot' } = { now: goods.kind === 'none' ? 'none' : goods.kind === 'yard' ? 'yard' : 'depot' };
  const goodsFallback: { now: string | null } = { now: null };
  const sidings = Math.min(goods.sidings, MAX_DRAWN_SIDINGS);
  // Run-round loops for goods trains (plan rules 6 and 9c): each road holds the era's longest goods
  // train between the ramps of the loop's two turnouts (each moving one track spacing across).
  const goodsTrainM = goodsTrainLengthFor(params);
  const loopRampM = divergeLength(d, N);
  const loopLenM = goodsTrainM + 2 * loopRampM;
  // The station's run-round for the branch (plan rule 6) must not lengthen the station (owner
  // 2026-11-26: a 1.4 km throat could not be drawn into the main line). A through station has a
  // platform track each way joined to the running line(s) at both throats (over the crossovers where
  // double), and a terminus its run-round lane: an engine runs round its train on them, so no loop is
  // laid for the branch.
  const stationLoopExtAt = (_end: 'a' | 'b'): number => 0;
  // How far out each throat ends as the station's own tracks lay it, before any goods lead: a
  // reversing neck must fit inside it (it may not lengthen the station either).
  const naturalThroat = (end: 'a' | 'b'): number =>
    (end === 'a' ? zoneA.now : zoneB.now) + fanAt(end).fan + (doubleAt[end] ? 6 + divergeLength(d, N) : 0) + 6;
  // The depot's sidings: siding 0 with the branch alongside is its run-round loop, which holds the
  // trip train with room for the engine to get past it at each end (rule 9c; G rule 15: "trip × 6.4
  // m + 2 × 20 m", the 20 m an engine and its margin here), past the 4 m to the loop's points.
  const tripTrainM = tripTrainLengthFor(params);
  const depotFanLen = (() => {
    const deltas: number[] = [];
    for (let j = 1; j < sidings; j++) deltas.push(sidingOffset(j));
    const toes = ladderToes(deltas, N, ladderGap, 0);
    return toes.length ? toes[toes.length - 1]! : 0;
  })();
  const engineRoomM = engineLengthFor(params) + params.platformMarginM;
  const depotYardLen = Math.max(yardLen, tripTrainM + 2 * engineRoomM + 4 - depotFanLen - 2);
  return {
    addTrack, depotYardLen, extentOn, fanAt, goodsFallback, goodsLayout, leadReach, loopLenM, naturalThroat, outerOn, rectDry, rects,
    sidingOffset, sidings, stationLoopExtAt, toWorld, tripTrainM, yardLen,
  };
}

export type LayoutStationOnceFanAt = ReturnType<typeof layoutStationOnceFanAt>;
