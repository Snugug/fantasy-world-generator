import { scaleTraffic } from '../land-routes.js';
import { layStretch } from '../rail-lay.js';
import { edgeKey } from './dry-land.js';
import type { EmitRailArgs } from './emit-args.js';
import type { EmitChains } from './emit-chains.js';
import type { EmitTrunks } from './emit-trunks.js';
import { crossesTrack } from './emit.js';
import type { Route } from '@fantasy-maps/core';

/** Lays each chain as drawn track and makes its route. */
export function emitRoutes(args: EmitRailArgs, chainsPart: EmitChains, trunksPart: EmitTrunks) {
  const { busiestTonnes, chainTraffic, layRules, memo, pinnedEdges, settlementByCell, state } = args;
  const { chains, lonLatDirOf, tangentAt } = chainsPart;
  const { JUNCTION_THROATS_M, edgeRoute, emittedPairs, nextId, onTrunk, out, stationPoint } = trunksPart;
  for (const ch of chains) {
    const sU = settlementByCell.get(ch.u);
    const sV = settlementByCell.get(ch.v);
    if (!sU || !sV || sU.id === sV.id) continue;
    let allPinned = true;
    for (let i = 0; i + 1 < ch.cells.length; i++) {
      if (!pinnedEdges.has(edgeKey(ch.cells[i]!, ch.cells[i + 1]!))) {
        allPinned = false;
        break;
      }
    }
    if (allPinned) continue;
    const key = `${Math.min(sU.id, sV.id)}:${Math.max(sU.id, sV.id)}`;
    if (emittedPairs.has(key)) continue;
    emittedPairs.add(key);
    const firstU = ch.cells[1]!;
    const firstV = ch.cells[ch.cells.length - 2]!;
    const atU = tangentAt(ch.u, firstU);
    const atV = tangentAt(ch.v, firstV);
    // Track already laid by another stretch at either end (running out to a junction, or in from one).
    const laidEdge = (i: number): number => edgeRoute.get(edgeKey(ch.cells[i]!, ch.cells[i + 1]!)) ?? -1;
    let pre = 0;
    while (pre + 1 < ch.cells.length && laidEdge(pre) >= 0) pre++;
    let suf = ch.cells.length - 1;
    while (suf > pre && laidEdge(suf - 1) >= 0) suf--;
    const headTrunk = pre > 0 && pre < ch.cells.length - 1 ? out[laidEdge(pre - 1)]! : null;
    const tailTrunk = suf < ch.cells.length - 1 && suf > pre ? out[laidEdge(suf)]! : null;
    let head: ReturnType<typeof onTrunk> = null;
    let tail: ReturnType<typeof onTrunk> = null;
    let laid: ReturnType<typeof layStretch> | null = null;
    // The line is laid on the ground through the stretch's cells, free of their centres, leaving each
    // station along its axis (or, at a junction, along the track it leaves). A branch never crosses
    // the track it leaves: where its curve away would, it leaves from the next point the track offers.
    // A branch runs beside the track it leaves at the turnout angle for as long as it stays clear of
    // it, so its curve away opens broadly instead of hooking off a short throat.
    let found = false;
    for (const throatMeters of headTrunk || tailTrunk ? JUNCTION_THROATS_M : [0]) {
      if (found) break;
      for (let choice = 0; choice < 64; choice++) {
        const h = headTrunk ? onTrunk(headTrunk, sU, ch.cells[pre]!, ch.cells[pre + 1]!, choice) : null;
        const t = tailTrunk ? onTrunk(tailTrunk, sV, ch.cells[suf]!, ch.cells[suf - 1]!, choice) : null;
        if (choice > 0 && !h && !t) break;
        const layWith = (smooth: boolean): ReturnType<typeof layStretch> => {
          const cellsIn = ch.cells.slice(h ? pre : 0, t ? suf + 1 : ch.cells.length);
          const start = h ? h.at : (stationPoint.get(ch.u) ?? [sU.lon, sU.lat]);
          const end = t ? t.at : (stationPoint.get(ch.v) ?? [sV.lon, sV.lat]);
          const startOut = h ? h.dir : atU ? lonLatDirOf(ch.u, atU) : null;
          const endOut = t ? t.dir : atV ? lonLatDirOf(ch.v, atV) : null;
          // The laid line is a function of these alone (and the world), so a later plan reads it back.
          const key = `${cellsIn.join(',')}|${start[0]},${start[1]}|${end[0]},${end[1]}|${startOut ? `${startOut[0]},${startOut[1]}` : ''}|${endOut ? `${endOut[0]},${endOut[1]}` : ''}|${h ? 1 : 0}${t ? 1 : 0}|${throatMeters}|${smooth ? 1 : 0}`;
          let stretch = memo.laid.get(key);
          if (!stretch) {
            stretch = layStretch(state, layRules, cellsIn, start as [number, number], end as [number, number], startOut, endOut, { start: !!h, end: !!t, ...(throatMeters > 0 ? { throatMeters } : {}) }, smooth);
            memo.laid.set(key, stretch);
          }
          return stretch;
        };
        let lay = layWith(true);
        // Smoothing slides the line within its cells; where that takes it across a line already drawn,
        // the stretch is laid as it lay before smoothing.
        if (out.some((o) => o !== headTrunk && o !== tailTrunk && crossesTrack(lay.coords, o.coordinates))) lay = layWith(false);
        if (!laid) (laid = lay), (head = h), (tail = t);
        // Nor any track already drawn: a branch leaving early runs beside the track through cells
        // other lines may also cross.
        const crosses =
          (h && headTrunk && crossesTrack(lay.coords, headTrunk.coordinates)) ||
          (t && tailTrunk && crossesTrack(lay.coords, tailTrunk.coordinates)) ||
          ((h || t) && out.some((o) => o !== headTrunk && o !== tailTrunk && crossesTrack(lay.coords, o.coordinates)));
        if (!crosses) {
          (laid = lay), (head = h), (tail = t);
          found = true;
          break;
        }
      }
    }
    laid = laid!;
    /** Gives route `t` the junction point `p` as a point of its own at index `k` (its tunnels and shared runs move with it). */
    const addPoint = (t: Route, k: number, p: [number, number]): void => {
      if (k <= 0 || k >= t.coordinates.length / 2) return;
      const c = new Float32Array(t.coordinates.length + 2);
      c.set(t.coordinates.subarray(0, 2 * k), 0);
      c[2 * k] = p[0];
      c[2 * k + 1] = p[1];
      c.set(t.coordinates.subarray(2 * k), 2 * k + 2);
      t.coordinates = c;
      const up = (x: number): number => (x >= k ? x + 1 : x);
      if (t.tunnelSpans) t.tunnelSpans = t.tunnelSpans.map(([a, b]) => [up(a), up(b)] as [number, number]);
      if (t.sharedSpans) t.sharedSpans = t.sharedSpans.map(([a, b]) => [up(a), up(b)] as [number, number]);
    };
    if (head && headTrunk && head.insertAt > 0) addPoint(headTrunk, head.insertAt, head.at);
    if (tail && tailTrunk && tail.insertAt > 0) addPoint(tailTrunk, tail.insertAt, tail.at);
    const parts: number[] = [];
    const spans: Array<[number, number]> = [];
    const sharedSpans: Array<[number, number]> = [];
    const pushPart = (pts: Float32Array, tun: ReadonlyArray<readonly [number, number]>, shared: boolean): void => {
      const skip = parts.length > 0 ? 1 : 0;
      const base = parts.length / 2 - skip;
      for (let k = skip * 2; k < pts.length; k++) parts.push(pts[k]!);
      for (const [a, b] of tun) if (a >= skip && b >= skip) spans.push([base + a, base + b]);
      if (shared) sharedSpans.push([Math.max(0, base), parts.length / 2 - 1]);
    };
    if (head) pushPart(head.coords, head.tunnels, true);
    pushPart(laid.coords, laid.tunnelSpans, false);
    if (tail) {
      // From the junction on to the station: the trunk's points read the other way.
      const n = tail.coords.length / 2;
      const rev = new Float32Array(tail.coords.length);
      for (let k = 0; k < n; k++) (rev[2 * k] = tail.coords[2 * (n - 1 - k)]!), (rev[2 * k + 1] = tail.coords[2 * (n - 1 - k) + 1]!);
      pushPart(rev, tail.tunnels.map(([a, b]) => [n - 1 - b, n - 1 - a] as [number, number]), true);
    }
    const coords = Float32Array.from(parts);
    const carried = chainTraffic.get(`${Math.min(sU.id, sV.id)}:${Math.max(sU.id, sV.id)}`);
    out.push({
      id: nextId.now++,
      medium: 'rail',
      surface: null,
      cellPath: Uint32Array.from(ch.cells),
      coordinates: coords,
      ...(spans.length > 0 ? { tunnelSpans: spans } : {}),
      ...(sharedSpans.length > 0 ? { sharedSpans } : {}),
      fromSettlementId: sU.id,
      toSettlementId: sV.id,
      // Trade and state tonnage on the scale of land routes; the other two are set by the ontology.
      traffic: {
        trade: scaleTraffic((carried?.market ?? 0) + (carried?.goods ?? 0), busiestTonnes),
        administrative: scaleTraffic(carried?.state ?? 0, busiestTonnes),
        pilgrimage: 0.25,
        military: 0.65,
      },
      pinned: false,
    });
    for (let i = 0; i + 1 < ch.cells.length; i++) {
      const k = edgeKey(ch.cells[i]!, ch.cells[i + 1]!);
      if (!edgeRoute.has(k)) edgeRoute.set(k, out.length - 1);
    }
  }
}

export type EmitRoutes = ReturnType<typeof emitRoutes>;
