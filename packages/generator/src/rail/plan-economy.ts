import type { TrafficByClass } from '../economy-trade.js';
import { MinHeap } from '../min-heap.js';
import {
  buildRailEconomy,
  lineScore,
  pavedKmByPolityLand,
  railJourneyCost,
  railShare,
  shareByRail,
  terrainCostFactor,
} from '../rail-economics.js';
import { edgeKey } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { Settlement } from '@fantasy-maps/core';

export interface Assessment {
  /** Kilometres of new track. */
  km: number;
  /** Cost in kilometres of level line. */
  costKm: number;
  /** Tonnes a year the line would carry that do not go by rail today. */
  tonnes: number;
  score: number;
}
/** What a line is worth: metres by rail between stations, the trade it would win, and the traffic over each link. */
export function planEconomy(args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths) {
  const { baseRoutes, memo, state, tech } = args;
  const { cells } = reportPart;
  const {
    chainByPair, chainList, landComp, pairKeyOf, railGraph, settlementByCell, splitAtStations, stations, tunnelCostOfStep, tunnelGrade,
    tunnelMetersOfHalfEdge,
  } = worldPart;
  const { cellMeters } = pathsPart;
  // ---------------------------------------------------------------------------------------------
  // What the railway is for (rail round 3): how much each polity may build, what each line would
  // carry, and what it would cost.
  // ---------------------------------------------------------------------------------------------
  // The same world and routes in every plan: worked out once.
  const economy = (memo.economy ??= buildRailEconomy(state, baseRoutes));
  const share = railShare(tech.railMaturity);
  const pavedKm = pavedKmByPolityLand(state, baseRoutes, landComp, cellMeters);
  const pathMeters = (path: ReadonlyArray<number>): number => {
    let m = 0;
    for (let i = 0; i + 1 < path.length; i++) m += cellMeters(path[i]!, path[i + 1]!);
    return m;
  };
  /** Station id → [station id, metres of track] for every stretch laid, plus `extra` stretches. */
  const railLinks = (extra: ReadonlyArray<ReadonlyArray<number>> = []): Map<number, Array<[number, number]>> => {
    const links = new Map<number, Array<[number, number]>>();
    const add = (a: number, b: number, m: number): void => {
      (links.get(a) ?? links.set(a, []).get(a)!).push([b, m]);
      (links.get(b) ?? links.set(b, []).get(b)!).push([a, m]);
    };
    for (let i = 0; i < chainList.length; i++) {
      const c = chainList[i]!;
      if (c.meters !== c.meters) c.meters = pathMeters(c.chain);
      add(c.lo, c.hi, c.meters);
    }
    for (const seg of extra) {
      const a = settlementByCell.get(seg[0]!)!;
      const b = settlementByCell.get(seg[seg.length - 1]!)!;
      if (a.id !== b.id && !chainByPair.has(pairKeyOf(a.id, b.id))) add(a.id, b.id, pathMeters(seg));
    }
    return links;
  };
  /** Metres by rail from station `from` to every station it reaches, and the station before each on the way. */
  const railMetersOver = (
    links: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>,
    from: number,
  ): { meters: Map<number, number>; via: Map<number, number> } => {
    const meters = new Map<number, number>([[from, 0]]);
    const via = new Map<number, number>();
    const done = new Set<number>();
    // The nearest station not yet done, the lower id among equals, each time: a heap of every
    // distance found, where a station comes out first at its least.
    const heap = new MinHeap();
    heap.push(from, 0);
    for (let u = heap.popId(); u >= 0; u = heap.popId()) {
      if (done.has(u)) continue;
      done.add(u);
      const d = meters.get(u)!;
      const list = links.get(u);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const v = list[i]![0];
        const nm = d + list[i]![1];
        if ((meters.get(v) ?? Infinity) > nm) {
          meters.set(v, nm);
          via.set(v, u);
          heap.push(v, nm);
        }
      }
    }
    return { meters, via };
  };
  // Rail distances over the network as laid, kept until more track is laid.
  let linksAsLaid: Map<number, Array<[number, number]>> | null = null;
  const metersAsLaid = new Map<number, Map<number, number>>();
  let laidAt = -1;
  const railMetersFrom = (from: number): Map<number, number> => {
    if (laidAt !== railGraph.now.edges.size) {
      laidAt = railGraph.now.edges.size;
      linksAsLaid = null;
      metersAsLaid.clear();
    }
    let m = metersAsLaid.get(from);
    if (!m) {
      linksAsLaid ??= railLinks();
      m = railMetersOver(linksAsLaid, from).meters;
      metersAsLaid.set(from, m);
    }
    return m;
  };
  /**
   * What laying `path` would cost and carry. Cost: each kilometre of new track times its ground
   * (level 1, foothill 2, mountain 3), tunnel at the tunnel rate. Tonnes: every demand pair between
   * two stations that the line newly joins by rail, or joins by a shorter way, and that rail then
   * carries for less than the pair pays today.
   */
  /** Share of a pair's traffic won to rail when its journey by rail becomes `metersNow` (from `metersBefore`, or from none). */
  const gainByRail = (presentCost: number, metersNow: number, metersBefore: number | undefined): number =>
    Math.max(
      0,
      shareByRail(railJourneyCost(metersNow / 1000), presentCost) -
        (metersBefore === undefined ? 0 : shareByRail(railJourneyCost(metersBefore / 1000), presentCost)),
    );
  const assess = (path: ReadonlyArray<number>): Assessment => {
    let km = 0;
    let costKm = 0;
    for (let i = 0; i + 1 < path.length; i++) {
      const u = path[i]!;
      const v = path[i + 1]!;
      if (railGraph.now.edges.has(edgeKey(u, v))) continue;
      const meters = cellMeters(u, v);
      const rise = Math.abs(cells.elevationMeters[v]! - cells.elevationMeters[u]!);
      const under = tunnelMetersOfHalfEdge(u, v);
      km += meters / 1000;
      costKm += ((meters - under) / 1000) * terrainCostFactor(Math.min(rise / meters, tunnelGrade)) + (under / 1000) * tunnelCostOfStep(u, v);
    }
    // Stations before and after: every pair of them whose journey by rail gets shorter.
    const stretches = splitAtStations(path);
    const after = railLinks(stretches);
    const touched = new Set<number>();
    for (const c of path) {
      const s = settlementByCell.get(c);
      if (s) touched.add(s.id);
    }
    let tonnes = 0;
    const counted = new Set<number>();
    for (const id of [...touched].sort((x, y) => x - y)) {
      const before = stations.has(id) ? railMetersFrom(id) : null;
      const now = railMetersOver(after, id).meters;
      // Every station whose distance from this one changed has its pairs with all others re-priced
      // below; here, this station's own pairs.
      for (const i of economy.pairsOf.get(id) ?? []) {
        if (counted.has(i)) continue;
        const p = economy.pairs[i]!;
        const other = p.a === id ? p.b : p.a;
        const mNow = now.get(other);
        if (mNow === undefined) continue;
        const mBefore = before?.get(other);
        if (mBefore !== undefined && mNow >= mBefore) continue;
        counted.add(i);
        tonnes += p.tonnes * gainByRail(p.presentCost, mNow, mBefore);
      }
    }
    // A line that joins two pieces, or closes a gap, also shortens journeys between stations it
    // does not touch: those that pass over it.
    const ends = [...touched].filter((id) => stations.has(id));
    if (ends.length >= 2) {
      const a = ends[0]!;
      const b = ends[ends.length - 1]!;
      const fromA = railMetersOver(after, a).meters;
      const fromB = railMetersOver(after, b).meters;
      const oldA = railMetersFrom(a);
      const oldB = railMetersFrom(b);
      const nearA = [...oldA.keys()].filter((id) => !touched.has(id));
      const nearB = new Set([...oldB.keys()].filter((id) => !touched.has(id)));
      for (const i of nearA) {
        for (const pi of economy.pairsOf.get(i) ?? []) {
          if (counted.has(pi)) continue;
          const p = economy.pairs[pi]!;
          const j = p.a === i ? p.b : p.a;
          if (!nearB.has(j)) continue;
          const mNow = Math.min(fromA.get(i)! + fromA.get(j)!, fromB.get(i)! + fromB.get(j)!, oldA.get(i)! + fromA.get(b)! + oldB.get(j)!);
          const mBefore = railMetersFrom(i).get(j);
          if (mBefore !== undefined && mNow >= mBefore) continue;
          counted.add(pi);
          tonnes += p.tonnes * gainByRail(p.presentCost, mNow, mBefore);
        }
      }
    }
    return { km, costKm, tonnes, score: lineScore(tonnes, costKm) };
  };
  /** Tonnes a year that would go by rail between `s` and stations `metersTo` away by rail. */
  const tonnesWith = (s: Settlement, metersTo: (otherId: number) => number | undefined): number => {
    let tonnes = 0;
    for (const i of economy.pairsOf.get(s.id) ?? []) {
      const p = economy.pairs[i]!;
      const meters = metersTo(p.a === s.id ? p.b : p.a);
      if (meters !== undefined) tonnes += p.tonnes * shareByRail(railJourneyCost(meters / 1000), p.presentCost);
    }
    return tonnes;
  };
  /**
   * What each stretch of `links` carries: of every demand pair between two of its stations, the
   * share that rail's cost against what the pair pays today wins (`shareByRail`), over the shortest
   * way by rail.
   */
  const trafficOver = (links: Map<number, Array<[number, number]>>): Map<string, TrafficByClass> => {
    const out = new Map<string, TrafficByClass>();
    for (const from of [...links.keys()].sort((x, y) => x - y)) {
      let search: { meters: Map<number, number>; via: Map<number, number> } | null = null;
      for (const i of economy.pairsOf.get(from) ?? []) {
        const p = economy.pairs[i]!;
        if (p.a !== from || !links.has(p.b)) continue;
        search ??= railMetersOver(links, from);
        const meters = search.meters.get(p.b);
        if (meters === undefined) continue;
        const byRail = p.tonnes * shareByRail(railJourneyCost(meters / 1000), p.presentCost);
        for (let at = p.b; at !== from; ) {
          const before = search.via.get(at)!;
          const key = pairKeyOf(before, at);
          const t = out.get(key) ?? out.set(key, { market: 0, goods: 0, state: 0 }).get(key)!;
          t[p.cls] += byRail;
          at = before;
        }
      }
    }
    return out;
  };
  return { economy, pathMeters, pavedKm, railLinks, railMetersOver, trafficOver };
}

export type PlanEconomy = ReturnType<typeof planEconomy>;
