import type { Pt } from '../geom-helpers.js';
import type { AssignStationServicesArgs } from './assign-station-services-args.js';
import { divergeLength, divergePts, type StationServicePath, type StationTrackRole } from './station-layout.js';
import type { StationCall } from '@fantasy-maps/core';

/** Part of `assignStationServices`: `calls`, `lanes`, `tracks`, `params`, `d`, `left` and what goes with them. */
export function assignStationServicesAssign(args: AssignStationServicesArgs) {
  const { inp } = args;
  const { calls, lanes, tracks, params } = inp;
  const d = inp.trackSpacingM;
  const N = inp.turnoutN;
  const left = (dir: 'aToB' | 'bToA'): 1 | -1 => (dir === 'aToB' ? 1 : -1);
  const other = (dir: 'aToB' | 'bToA'): 'aToB' | 'bToA' => (dir === 'aToB' ? 'bToA' : 'aToB');
  const ofDir = (dir: 'aToB' | 'bToA', roles: readonly StationTrackRole[]): number[] =>
    lanes.flatMap((ln, i) => (roles.includes(ln.role) && ln.y * left(dir) > 0 && ln.connA && ln.connB ? [i] : []));
  const bays = (e: 'a' | 'b'): number[] => lanes.flatMap((ln, i) => (ln.role === 'bay' && (e === 'a' ? ln.connA : ln.connB) ? [i] : []));
  // The goods side: the yard's, else the side the goods branch leaves the station by, else the building's.
  let goodsSide = inp.goodsSide;
  const branchTrack = inp.freightTracks.find((t) => tracks[t]?.role === 'goods-branch');
  if (goodsSide === null && branchTrack !== undefined) {
    const p = tracks[branchTrack]!.pts[0]!;
    const o = inp.toWorld(0, 0);
    const l1 = inp.toWorld(0, 1);
    goodsSide = (p[0] - o[0]) * (l1[0] - o[0]) + (p[1] - o[1]) * (l1[1] - o[1]) >= 0 ? 1 : -1;
  }
  const gSide = goodsSide ?? inp.buildingSide;
  const load = new Map<number, number>();
  const pick = (cands: readonly number[]): number => {
    let best = -1;
    for (const i of cands) {
      if (best < 0) {
        best = i;
        continue;
      }
      const li = load.get(i) ?? 0;
      const lb = load.get(best) ?? 0;
      if (li < lb - 1e-9 || (Math.abs(li - lb) <= 1e-9 && lanes[i]!.y * inp.buildingSide > lanes[best]!.y * inp.buildingSide + 1e-9)) best = i;
    }
    return best;
  };
  const nearestGoods = (cands: readonly number[]): number => {
    let best = -1;
    for (const i of cands) if (best < 0 || lanes[i]!.y * gSide > lanes[best]!.y * gSide + 1e-9) best = i;
    return best;
  };
  // ---- Paths in station coordinates.
  const facingLaid = new Set<'a' | 'b'>();
  const runYFor = (dir: 'aToB' | 'bToA', e: 'a' | 'b'): number => (inp.doubleAt[e] ? (left(dir) * d) / 2 : 0);
  /** From throat end `e` inwards to the start of lane `li`'s own points there: the running line, and a crossover onto the lane's running line where it is the other one. */
  const approach = (e: 'a' | 'b', dir: 'aToB' | 'bToA', li: number): Array<[number, number]> => {
    const sgn = e === 'a' ? -1 : 1;
    const yRun = runYFor(dir, e);
    const laneRun = lanes[li]!.runY[e];
    const out: Array<[number, number]> = [[sgn * inp.throatEndsM[e], yRun]];
    const delta = laneRun - yRun;
    if (Math.abs(delta) > 0.05) {
      const c0 = inp.crossoverM[e];
      const xl = divergeLength(delta, N);
      const xover = divergePts(sgn * (c0 + xl), yRun, -sgn, delta, N);
      out.push(...xover);
      // The throat's crossover runs from the +y line out to the −y line in; a train crossing the
      // other way (−y out to +y in) needs the facing one beside it, a scissors crossover (L, throat).
      if (yRun < 0 && !facingLaid.has(e)) {
        facingLaid.add(e);
        tracks.push({ role: 'crossover', pts: xover.map(([s, y]) => inp.toWorld(s, y)) });
      }
    }
    return out;
  };
  /** Lane `li`'s points inwards from end `e`, cut at the far platform end when `cut`. */
  const laneFrom = (e: 'a' | 'b', li: number, cut: boolean): Array<[number, number]> => {
    const pts = e === 'a' ? [...lanes[li]!.pts] : [...lanes[li]!.pts].reverse();
    if (!cut) return pts;
    const stopS = e === 'a' ? inp.platformHalfM : -inp.platformHalfM;
    const past = (s: number): boolean => (e === 'a' ? s > stopS : s < stopS);
    const out: Array<[number, number]> = [];
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k]!;
      if (!past(p[0])) {
        out.push(p);
        continue;
      }
      const q = out[out.length - 1];
      if (q) {
        const t = (stopS - q[0]) / (p[0] - q[0] || 1e-9);
        out.push([stopS, q[1] + (p[1] - q[1]) * t]);
      }
      break;
    }
    return out;
  };
  const join = (parts: Array<Array<[number, number]>>): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (const part of parts) {
      for (const p of part) {
        const q = out[out.length - 1];
        if (!q || Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) > 1e-6) out.push(p);
      }
    }
    return out;
  };
  /** How far a point at s is into end e's blend: 1 from where its lane leaves the running line outwards, 0 from the platform end inwards. */
  const blend = (e: 'a' | 'b', s: number, li: number): number => {
    const sgn = e === 'a' ? -1 : 1;
    const along = s * sgn;
    if (along <= 0) return 0;
    const ln = lanes[li]!;
    const first = e === 'a' ? ln.pts[0] : ln.pts[ln.pts.length - 1];
    const inner = inp.platformEndsM[e];
    const toeAt = first && Math.abs(first[1] - ln.y) > 0.05 ? Math.abs(first[0]) : inp.zoneM[e];
    const outer = Math.max(inner + 1, toeAt);
    return Math.max(0, Math.min(1, (along - inner) / (outer - inner)));
  };
  const paths: StationServicePath[] = [];
  const onTrack = new Set<string>();
  const assign = (
    serviceId: number,
    dir: 'aToB' | 'bToA',
    role: 'through' | 'in' | 'out',
    li: number,
    e: 'a' | 'b' | null,
    cut: boolean,
  ): void => {
    const ln = lanes[li]!;
    if (ln.track < 0) return;
    const t = tracks[ln.track]!;
    // A service already on this track this way (its through trains, where its short workings also
    // turn back on it) keeps its one place there: the paths coincide on the track.
    const own = `${li}|${dir}|${serviceId}`;
    if (!onTrack.has(own)) {
      onTrack.add(own);
      (t.services ??= []).push({ serviceId, dir });
    }
    let local: Array<[number, number]>;
    let from: 'a' | 'b' | null;
    let to: 'a' | 'b' | null;
    if (role === 'through') {
      from = dir === 'aToB' ? 'a' : 'b';
      to = dir === 'aToB' ? 'b' : 'a';
      const inner = laneFrom(from, li, false);
      local = join([approach(from, dir, li), inner, [...approach(to, dir, li)].reverse()]);
    } else {
      // In by end e (arriving direction) or out by it (the path laid inwards, then turned round).
      const inwards = join([approach(e!, dir, li), laneFrom(e!, li, cut)]);
      local = role === 'in' ? inwards : [...inwards].reverse();
      from = role === 'in' ? e : null;
      to = role === 'out' ? e : null;
    }
    // Points where the blend into each end begins and ends (the platform zone's edge, the plain
    // track's), so a straight path's band settles to its own track's between them.
    const breaks = [-inp.zoneM.a, -inp.platformEndsM.a, inp.platformEndsM.b, inp.zoneM.b];
    const dense: Array<[number, number]> = [];
    for (let i = 0; i < local.length; i++) {
      const q = local[i]!;
      if (i > 0) {
        const o = local[i - 1]!;
        const cuts = breaks.filter((b) => (b - o[0]) * (b - q[0]) < 0).sort((x, y2) => (q[0] > o[0] ? x - y2 : y2 - x));
        for (const b of cuts) {
          const t = (b - o[0]) / (q[0] - o[0]);
          dense.push([b, o[1] + (q[1] - o[1]) * t]);
        }
      }
      dense.push(q);
    }
    const pts: Pt[] = [];
    const endWeights: number[] = [];
    for (const [s, y] of dense) {
      const sideEnd: 'a' | 'b' = s < 0 ? 'a' : 'b';
      const w = blend(sideEnd, s, li);
      const q = from === sideEnd ? -w : to === sideEnd ? w : 0;
      // At a single-track end the open line's stripes sit beside a double line's ground (rule above).
      const shift = !inp.doubleAt[sideEnd] && q !== 0 ? (left(dir) * d * Math.abs(q)) / 2 : 0;
      pts.push(inp.toWorld(s, y + shift));
      endWeights.push(q);
    }
    if (pts.length >= 2) paths.push({ serviceId, dir, role, track: ln.track, from, to, pts, endWeights, bands: [], trackBand: [0, 1], endBands: { from: null, to: null } });
  };
  // A service's calls that use the station alike (its own trains and short workings over the same
  // ends) are its one line here: one track, its trains a day together.
  const merged = new Map<string, StationCall>();
  for (const c of calls) {
    const key = `${c.serviceId}|${c.kind}|${c.stops}|${[...c.ends].sort().join('')}`;
    const m = merged.get(key);
    merged.set(key, m ? { ...m, trainsPerDay: m.trainsPerDay + c.trainsPerDay } : c);
  }
  const order = [...merged.values()].sort((p, q) => q.trainsPerDay - p.trainsPerDay || p.serviceId - q.serviceId);
  const goodsCalling: number[] = [];
  for (const call of order) {
    if (!(call.trainsPerDay > 0) || call.ends.length === 0) continue;
    const goods = call.kind === 'goods';
    const weight = call.trainsPerDay * (goods ? params.goodsPathWeight : 1);
    const addLoad = (li: number): void => {
      load.set(li, (load.get(li) ?? 0) + weight);
    };
    if (goods && call.stops && !goodsCalling.includes(call.serviceId)) goodsCalling.push(call.serviceId);
    if (call.ends.length === 2 && !inp.terminus) {
      for (const dir of ['aToB', 'bToA'] as const) {
        const platform = ofDir(dir, ['platform', 'running']);
        const through = ofDir(dir, ['through']);
        let li: number;
        if (goods && call.stops) li = nearestGoods([...platform, ...through]);
        else if (!call.stops && through.length > 0) li = pick(through);
        else li = pick(platform.length > 0 ? platform : through);
        if (li < 0) continue;
        assign(call.serviceId, dir, 'through', li, null, false);
        addLoad(li);
      }
      continue;
    }
    // Turning back at its one end (a terminus: always its a end).
    const e: 'a' | 'b' = inp.terminus ? 'a' : call.ends[0]!;
    const inDir: 'aToB' | 'bToA' = e === 'a' ? 'aToB' : 'bToA';
    const bayHere = bays(e);
    if (bayHere.length > 0) {
      const li = goods ? nearestGoods(bayHere) : pick(bayHere);
      assign(call.serviceId, inDir, 'in', li, e, false);
      assign(call.serviceId, other(inDir), 'out', li, e, false);
      addLoad(li);
      continue;
    }
    // No bay: it stands at its arriving direction's track to the far platform end and leaves back
    // along the same track (its engine having run round it), crossing to its own running line at the
    // throat as a train leaving a bay does, so its line is one (owner 2026-11-26: broken lines).
    const cands = [...ofDir(inDir, ['platform', 'running']), ...ofDir(inDir, ['through'])];
    const li = goods ? nearestGoods(cands) : pick(cands);
    if (li < 0) continue;
    assign(call.serviceId, inDir, 'in', li, e, true);
    assign(call.serviceId, other(inDir), 'out', li, e, true);
    addLoad(li);
  }
  // Goods at a station whose goods go to a depot (rule 3; rule 9c of the plan; G =
  // reports/Steam goods working and engine turning.md; owner 2026-11-26: every train works engine
  // first, never propelled along a running line). Each train is drawn on the tracks it actually runs
  // over (`routeTrain`: along tracks and through turnouts only the way a train can run, reversing
  // only where its engine can run round it or at a headshunt's end):
  // - With exchange sidings, a goods train calling runs no further than them (G rule 1): from where
  //   it leaves its own path at the station, it sets back into the inward road to its buffers (G rule
  //   12: by the trailing lead and the headshunt), leaving the depot's wagons; draws out and sets back
  //   into the outward road for the depot's wagons; and leaves from there to the running line it
  //   leaves by. The trip train (G rule 2, drawn under `tripServiceId`) takes the inward road's
  //   wagons to the depot engine first (its engine runs round on the station's tracks where it must),
  //   along the branch to the neck, on to the end of the headshunt, and sets them back to the loading
  //   bank; it leaves with the depot's wagons made up in the longest siding, by its far end over the
  //   depot's loop (its engine runs round on it, G rule 15), and runs back along the branch into the
  //   outward road.
  // - Without them (`exchangeFallback`), each goods train calling works the branch itself in the same
  //   way: in off its own path onto the branch, the depot, and out to the running line it leaves by.
  const exchange = inp.exchangeSidings ?? [];
  return { branchTrack, exchange, goodsCalling, params, paths, tracks };
}

export type AssignStationServicesAssign = ReturnType<typeof assignStationServicesAssign>;
