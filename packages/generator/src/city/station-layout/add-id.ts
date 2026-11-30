import type { Pt } from '../geom-helpers.js';
import type { AssignStationServicesArgs } from './assign-station-services-args.js';
import type { AssignStationServicesAssign } from './assign.js';
import { cutPath, type TrainState, type TurnAllowed } from './cut-path.js';
import { routeTrain } from './route-train.js';
import type { StationServicePath } from './station-layout.js';
import { goodsTrainLengthFor, tripTrainLengthFor } from '@fantasy-maps/core';

/** Part of `assignStationServices`: `onTrackIds`, `onRunIds`, `addId`. */
export function assignStationServicesAddId(args: AssignStationServicesArgs, assignPart: AssignStationServicesAssign) {
  const { inp } = args;
  const { branchTrack, exchange, goodsCalling, params, paths, tracks } = assignPart;
  if (branchTrack !== undefined && goodsCalling.length > 0) {
    const toLocal = (() => {
      const o = inp.toWorld(0, 0);
      const ux = inp.toWorld(1, 0);
      const ax: Pt = [ux[0] - o[0], ux[1] - o[1]];
      return (q: Pt): number => (q[0] - o[0]) * ax[0] + (q[1] - o[1]) * ax[1];
    })();
    // Where a train may reverse: on a station running or platform track (its engine runs round it over
    // the crossovers at both throats), in a bay or on its run-round loop (laid for that), or at the far
    // end of a headshunt (drawn out onto it, set back).
    const trackLenOf = (ti: number): number => {
      const q = tracks[ti]!.pts;
      let len = 0;
      for (let i = 1; i < q.length; i++) len += Math.hypot(q[i]![0] - q[i - 1]![0], q[i]![1] - q[i - 1]![1]);
      return len;
    };
    /** Where a train `trainM` metres long may reverse. */
    const canTurnFor = (trainM: number) => (ti: number, atFarEnd: boolean, at: Pt, arrivedAlong: boolean): TurnAllowed => {
      const r = tracks[ti]!.role;
      const none = { shunt: false, runRound: false };
      // Drawn out onto a headshunt and set back from its far end.
      if (r === 'headshunt') return { shunt: atFarEnd, runRound: false };
      // The station's loop where it holds the train (the depot's loop is worked by the depot's own
      // moves), or a bay (its release crossover): set back, or the engine runs round its train.
      // (Run round there once it has run along the loop to its far end, the whole train on it.)
      if (r === 'run-round') return inp.freightTracks.includes(ti) ? none : { shunt: true, runRound: arrivedAlong && atFarEnd && trackLenOf(ti) >= trainM };
      if (r === 'bay') return { shunt: true, runRound: true };
      // A station's own running or platform track: set back anywhere; its engine can run round it only
      // where it stands between the turnouts that join the tracks at each throat, and they are far
      // enough apart to hold it (the engine leaves it at one end, passes it on another track and comes
      // back on at the other).
      if (r === 'platform' || r === 'running' || r === 'through') {
        const sAt = toLocal(at);
        const zb = inp.terminus ? inp.zoneM.a : inp.zoneM.b;
        const between = arrivedAlong && sAt >= -inp.zoneM.a - 1e-6 && sAt <= zb + 1e-6 && inp.zoneM.a + zb >= trainM;
        return { shunt: true, runRound: between };
      }
      return none;
    };
    const goodsTrainM = goodsTrainLengthFor(params);
    const tripM = tripTrainLengthFor(params);
    let canTurn = canTurnFor(goodsTrainM);
    const push = (serviceId: number, piece: { track: number; pts: Pt[]; engineAhead?: boolean }): void => {
      if (piece.pts.length < 2) return;
      const dir: 'aToB' | 'bToA' = toLocal(piece.pts[piece.pts.length - 1]!) >= toLocal(piece.pts[0]!) ? 'aToB' : 'bToA';
      const t = tracks[piece.track]!;
      if (!(t.services ?? []).some((x) => x.serviceId === serviceId)) (t.services ??= []).push({ serviceId, dir });
      paths.push({
        serviceId,
        dir,
        role: 'branch',
        track: piece.track,
        from: null,
        to: null,
        pts: piece.pts,
        engineLeads: piece.engineAhead ?? true,
        endWeights: piece.pts.map(() => 0),
        bands: [],
        trackBand: [0, 1],
        endBands: { from: null, to: null },
      });
    };
    const branchLen = tracks[branchTrack]!.pts.length;
    const trackLen = (ti: number): number => {
      const q = tracks[ti]!.pts;
      let l = 0;
      for (let i = 1; i < q.length; i++) l += Math.hypot(q[i]![0] - q[i - 1]![0], q[i]![1] - q[i - 1]![1]);
      return l;
    };
    const sidingsAtBank = (inp.goodsPlatformTracks ?? []).filter((ti) => tracks[ti]?.role === 'siding');
    const depotSidings = inp.freightTracks.filter((ti) => tracks[ti]?.role === 'siding');
    const bankSidings = sidingsAtBank.length > 0 ? sidingsAtBank : depotSidings;
    /** A start in a siding at its buffers, heading out of it (its last 12 m, travelled away from the buffers). */
    const fromBuffers = (ti: number): { track: number; pts: Pt[]; atStart: true } => {
      const sp = tracks[ti]!.pts;
      const e1 = sp[sp.length - 1]!;
      const e0 = sp[sp.length - 2]!;
      const sl = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
      const back: Pt = [e1[0] + ((e0[0] - e1[0]) * Math.min(12, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * Math.min(12, sl)) / sl];
      return { track: ti, pts: [e1, back], atStart: true };
    };
    /** From a train's own lines into the station: where it leaves them for the goods and rejoins them. */
    /** Routes a train off its own lines to the goods and back; whether it gets there and away. */
    const leaveOwn = (serviceId: number, goal: (st: TrainState) => boolean, startOut: { track: number; pts: Pt[]; atStart?: boolean }, trailing?: 'aToB' | 'bToA'): boolean => {
      const own = paths.filter((p) => p.serviceId === serviceId && p.role !== 'branch');
      let ins = own.filter((p) => p.role === 'in' || p.role === 'through');
      let outs = own.filter((p) => p.role === 'out' || p.role === 'through');
      // G rule 12: "A facing connection needs a run-round loop, or is served on the return trip." A
      // train running through both ways works the exchange only the way its lead trails, and passes
      // it the other way; one that only ever comes in facing it runs round on the station's tracks.
      if (trailing && ins.some((p) => p.dir === trailing)) {
        ins = ins.filter((p) => p.dir === trailing);
        outs = outs.filter((p) => p.role === 'out' || p.dir === trailing);
      }
      // Its own lines at the station run only as far as it really goes on them (owner 2026-11-26: a
      // goods train for the depot was drawn on into the passenger platform): the line it comes in on
      // ends where it turns off for the goods, the line it leaves by starts where it rejoins it.
      const routeIn = new Map<StationServicePath, Array<{ track: number; pts: Pt[]; engineAhead: boolean }>>();
      const routeOut = new Map<StationServicePath, Array<{ track: number; pts: Pt[]; engineAhead: boolean }>>();
      for (const inP of ins) {
        const r = routeTrain(tracks, [{ track: inP.track, pts: inP.pts }], goal, canTurn);
        if (r && r.length > 0) routeIn.set(inP, r);
      }
      for (const outP of outs) {
        // Away engine first.
        const r = routeTrain(tracks, [startOut], (st) => st.track === outP.track && st.onPath(outP.pts) && st.engineAhead, canTurn);
        if (r && r.length > 0) routeOut.set(outP, r);
      }
      // A train goes in only where it can also come out (a through train's line is cut only where both
      // its way in and its way out exist; otherwise it passes the station that way unbroken).
      const anyIn = [...routeIn.keys()].some((p) => p.role !== 'through' || routeOut.has(p));
      const anyOut = [...routeOut.keys()].some((p) => p.role !== 'through' || routeIn.has(p));
      const usable = (p: StationServicePath): boolean => (p.role === 'through' ? routeIn.has(p) && routeOut.has(p) : p.role === 'in' ? routeIn.has(p) && anyOut : routeOut.has(p) && anyIn);
      const keepTo = new Map<StationServicePath, Pt>();
      const keepFrom = new Map<StationServicePath, Pt>();
      for (const [p, r] of routeIn) {
        if (!usable(p)) continue;
        for (const piece of r) push(serviceId, piece);
        keepTo.set(p, r[0]!.pts[0]!);
      }
      for (const [p, r] of routeOut) {
        if (!usable(p)) continue;
        for (const piece of r) push(serviceId, piece);
        const last = r[r.length - 1]!;
        keepFrom.set(p, last.pts[last.pts.length - 1]!);
      }
      for (const p of own) {
        const to = keepTo.get(p);
        const from = keepFrom.get(p);
        if (!to && !from) continue;
        paths.splice(paths.indexOf(p), 1);
        // A through train's line is cut into the part it comes in on and the part it leaves by.
        if (to) paths.push(cutPath(p, null, to));
        if (from) paths.push(cutPath(p, from, null));
      }
      return keepTo.size > 0 && keepFrom.size > 0;
    };
    const branchStart = { track: branchTrack, pts: [tracks[branchTrack]!.pts[1]!, tracks[branchTrack]!.pts[0]!] };
    /** The depot's working, from the branch's station end: along it, to the loading bank, and away over the loop. */
    const workDepot = (serviceId: number): void => {
      push(serviceId, { track: branchTrack, pts: tracks[branchTrack]!.pts.map((q): Pt => [q[0], q[1]]) });
      const branchEnd = tracks[branchTrack]!.pts;
      const toBank = routeTrain(
        tracks,
        [{ track: branchTrack, pts: [branchEnd[branchLen - 2]!, branchEnd[branchLen - 1]!] }],
        (st) => bankSidings.includes(st.track) && st.atFarEnd && !st.engineAhead,
        canTurn,
      );
      for (const piece of toBank ?? []) push(serviceId, piece);
      const bankRoad = toBank && toBank.length > 0 ? toBank[toBank.length - 1]!.track : -1;
      // Leaving engine first: the train is made up in the longest siding and leaves by its far end over
      // the depot's loop onto the branch towards the station (the engine runs round it on the loop).
      // The siding the depot's loop leaves (siding 0, laid the longest): where the loop's points lie on
      // it; else the longest by measure.
      const loopTrack = inp.freightTracks.find((ti) => tracks[ti]?.role === 'run-round');
      const loopToe = loopTrack !== undefined ? tracks[loopTrack]!.pts[0] : undefined;
      const distToPolyline = (q: Pt, pts: readonly Pt[]): number => {
        let m = Infinity;
        for (let i = 0; i + 1 < pts.length; i++) {
          const [ax, ay] = pts[i]!;
          const [bx, by] = pts[i + 1]!;
          const dx = bx - ax;
          const dy = by - ay;
          const l2 = dx * dx + dy * dy;
          const t = l2 > 0 ? Math.max(0, Math.min(1, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l2)) : 0;
          m = Math.min(m, Math.hypot(ax + dx * t - q[0], ay + dy * t - q[1]));
        }
        return m;
      };
      const onLoop = loopToe ? depotSidings.find((ti) => distToPolyline(loopToe, tracks[ti]!.pts) <= 0.5) : undefined;
      const longest = onLoop ?? depotSidings.reduce<number>((a, b) => (a < 0 || (tracks[b]!.pts.length > 1 && trackLen(b) > trackLen(a)) ? b : a), -1);
      if (longest >= 0) {
        // Out of the loading road engine first and set back into the longest siding, where the depot's
        // wagons are made up (its line runs on unbroken from the bank to the loop, owner 2026-11-26).
        let stood: Pt | null = null;
        if (bankRoad >= 0 && bankRoad !== longest) {
          // Set back along it past the loop's points (its end there is joined to the loop, no buffer stop).
          const lp = tracks[longest]!.pts;
          const past: readonly Pt[] = loopToe ? [loopToe, lp[lp.length - 1]!] : [lp[lp.length - 2]!, lp[lp.length - 1]!];
          const toLongest = routeTrain(tracks, [fromBuffers(bankRoad)], (st) => st.track === longest && st.heading > 0 && !st.engineAhead && st.onPath(past), canTurn);
          for (const piece of toLongest ?? []) push(serviceId, piece);
          const last = toLongest?.[toLongest.length - 1];
          if (last && last.track === longest) stood = last.pts[last.pts.length - 1]!;
        }
        // From its buffer end (the last 12 m of it, past the loop's points), heading for the buffers.
        const sp = tracks[longest]!.pts;
        const e1 = sp[sp.length - 1]!;
        const e0 = sp[sp.length - 2]!;
        const sl = Math.hypot(e1[0] - e0[0], e1[1] - e0[1]) || 1;
        const back: Pt = [e1[0] + ((e0[0] - e1[0]) * Math.min(12, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * Math.min(12, sl)) / sl];
        // From where it was set back to, where it was (its line runs on from there).
        const from = stood ? { track: longest, pts: [stood, e1], atStart: true } : { track: longest, pts: [back, e1] };
        const away = routeTrain(tracks, [from], (st) => st.track === branchTrack && st.heading < 0 && st.engineAhead, () => ({ shunt: false, runRound: false }));
        for (const piece of away ?? []) push(serviceId, piece);
      }
    };
    if (exchange.length > 0) {
      const inRoad = exchange[0]!;
      const outRoad = exchange[Math.min(1, exchange.length - 1)]!;
      for (const serviceId of goodsCalling) {
        // Wagons first into the road (the engine pushing them in from its end).
        const worked = leaveOwn(serviceId, (st) => st.track === inRoad && st.atFarEnd && !st.engineAhead, fromBuffers(outRoad), inp.exchangeTrailing);
        if (worked && outRoad !== inRoad) {
          const shunt = routeTrain(tracks, [fromBuffers(inRoad)], (st) => st.track === outRoad && st.atFarEnd && !st.engineAhead, canTurn);
          for (const piece of shunt ?? []) push(serviceId, piece);
        }
      }
      const trip = inp.tripServiceId;
      if (trip !== undefined) {
        canTurn = canTurnFor(tripM);
        const out = routeTrain(tracks, [fromBuffers(inRoad)], (st) => st.track === branchTrack && st.heading > 0 && st.engineAhead, canTurn);
        for (const piece of out ?? []) push(trip, piece);
        workDepot(trip);
        const home = routeTrain(tracks, [branchStart], (st) => st.track === outRoad && st.atFarEnd && !st.engineAhead, canTurn);
        for (const piece of home ?? []) push(trip, piece);
      }
    } else {
      for (const serviceId of goodsCalling) {
        if (leaveOwn(serviceId, (st) => st.track === branchTrack && st.heading > 0 && st.engineAhead, branchStart)) workDepot(serviceId);
      }
    }
  }
  // Bands (rule 5: a service is one line on a track): each track's services side by side by id;
  // at each throat end, each running line's (the services coming in or leaving by that end that way)
  // by id, the order the open line beyond has them in (tiles world-geojson.ts `band`).
  const onTrackIds = new Map<number, number[]>();
  const onRunIds = new Map<string, number[]>();
  const addId = <K>(m: Map<K, number[]>, k: K, id: number): void => {
    const l = m.get(k);
    if (!l) m.set(k, [id]);
    else if (!l.includes(id)) l.push(id);
  };
  for (const p of paths) {
    addId(onTrackIds, p.track, p.serviceId);
    if (p.from) addId(onRunIds, `${p.from}|${p.dir}`, p.serviceId);
    if (p.to) addId(onRunIds, `${p.to}|${p.dir}`, p.serviceId);
  }
  for (const l of [...onTrackIds.values(), ...onRunIds.values()]) l.sort((x, y) => x - y);
  for (const p of paths) {
    const own = onTrackIds.get(p.track)!;
    const nT = own.length;
    // A track's bands lie in one order across it whichever way a train runs on it (by id from its
    // +y side, the left of a→b travel), so a service turning back in a bay keeps its band; a path's
    // bands are counted from the left of its own travel, so a b→a path counts them from the other side.
    const kFixed = own.indexOf(p.serviceId);
    const kT = p.dir === 'aToB' ? kFixed : nT - 1 - kFixed;
    const runAt = (e: 'a' | 'b' | null): [number, number] => {
      const l = e ? onRunIds.get(`${e}|${p.dir}`) : undefined;
      return l ? [l.indexOf(p.serviceId), l.length] : [kT, nT];
    };
    const [kF, nF] = runAt(p.from);
    const [kE, nE] = runAt(p.to);
    p.trackBand = [kT, nT];
    p.endBands = { from: p.from ? [kF, nF] : null, to: p.to ? [kE, nE] : null };
    p.bands = p.endWeights.map((q): [number, number] => {
      const w = Math.abs(q);
      const [k1, n1] = q < 0 ? [kF, nF] : [kE, nE];
      return [kT + (k1 - kT) * w, nT + (n1 - nT) * w];
    });
  }
}

export type AssignStationServicesAddId = ReturnType<typeof assignStationServicesAddId>;
