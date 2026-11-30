import type { TrafficByClass } from '../economy-trade.js';
import { MinHeap } from '../min-heap.js';
import {
  buildRailEconomy,
  pavedKmByPolityLand,
  railJourneyCost,
  shareByRail,
} from '../rail-economics.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';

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
  const { baseRoutes, memo, state, } = args;
  const {
    chainByPair, chainList, landComp, pairKeyOf, settlementByCell,
  } = worldPart;
  const { cellMeters } = pathsPart;
  // ---------------------------------------------------------------------------------------------
  // What the railway is for (rail round 3): how much each polity may build, what each line would
  // carry, and what it would cost.
  // ---------------------------------------------------------------------------------------------
  // The same world and routes in every plan: worked out once.
  const economy = (memo.economy ??= buildRailEconomy(state, baseRoutes));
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
