import { detCos } from '../det-math.js';
import { withServiceLevels } from '../rail-service-levels.js';
import { deriveRailServices } from '../rail-services.js';
import { junctionTriangleChords } from '../rail-triangles.js';
import { emitStationToStationRoutes } from './emit.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanBuilt } from './plan-built.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import type { RailService, Route } from '@fantasy-maps/core';

/**
 * The built network turned into routes: which track continues which at a station, interchanges, and the traffic each stretch carries.
 */
export function planEmit(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls,
  routeLinePart: PlanRouteLine, builtPart: PlanBuilt,
) {
  const { existingPinnedRailRoutes, memo, spurExempt, spurSteps, startRouteId, state, waterPortIds } = args;
  const { mesh, report } = reportPart;
  const { chainByPair, layRules, nodeNx, nodeNy, pinnedEdges, settlementByCell, settlementById } = worldPart;
  const { economy, railMetersOver } = economyPart;
  const { RULES, bulkIds } = callsPart;
  const { crossingTangent } = routeLinePart;
  const { builtGraph, builtLinks, chainTraffic } = builtPart;
  /** Settlements within reach beyond a station along the track whose first cell is `first` (a few stations out). */
  const reachBeyond = (station: number, first: number): Set<number> => {
    const ids = new Set<number>();
    const seen = new Set<number>([station, first]);
    let frontier = [first];
    for (let step = 0; step < 40 && frontier.length > 0; step++) {
      const next: number[] = [];
      for (const c of frontier) {
        const s = settlementByCell.get(c);
        if (s) ids.add(s.id);
        for (const nb of builtGraph.nodeNeighbors.get(c) ?? []) if (!seen.has(nb)) seen.add(nb), next.push(nb);
      }
      frontier = next;
    }
    return ids;
  };
  /** Rail metres from a settlement to every other on the built network, by settlement id. */
  const railFrom = new Map<number, Map<number, number>>();
  const builtMetersFrom = (id: number): Map<number, number> => {
    let m = railFrom.get(id);
    if (!m) railFrom.set(id, (m = railMetersOver(builtLinks, id).meters));
    return m;
  };
  const continuingFirst = (station: number, first: number, others: ReadonlyArray<number>): number | null => {
    const mine = reachBeyond(station, first);
    const at = settlementByCell.get(station)?.id;
    if (at === undefined) return null;
    const viaStation = builtMetersFrom(at);
    let stub: { first: number; size: number } | null = null;
    let best: number | null = null;
    let bestT = 0;
    for (const o of [...others].sort((x, y) => x - y)) {
      const theirs = reachBeyond(station, o);
      let t = 0;
      for (const id of mine) {
        if (theirs.has(id)) continue;
        for (const i of economy.pairsOf.get(id) ?? []) {
          const p = economy.pairs[i]!;
          const other = p.a === id ? p.b : p.a;
          if (!theirs.has(other) || mine.has(other)) continue;
          // Only goods whose shortest way by rail runs through this station (within 5%).
          const direct = builtMetersFrom(id).get(other);
          const a = viaStation.get(id);
          const b = viaStation.get(other);
          if (direct === undefined || a === undefined || b === undefined || a + b > direct * 1.05) continue;
          t += p.tonnes;
        }
      }
      if (t > bestT) (bestT = t), (best = o);
      if (t === 0 && bestT === 0 && (stub === null || theirs.size < stub.size)) stub = { first: o, size: theirs.size };
    }
    // No tonnes either way: the track whose line ends soonest beyond the station, so the joining
    // line's trains run through to its end rather than stopping one station short of it (owner,
    // 2026-11-20, Chaoxian: changing trains one stop short "doesn't feel right").
    return best ?? stub?.first ?? null;
  };
  const emitted = emitStationToStationRoutes(
    state,
    builtGraph,
    settlementByCell,
    nodeNx,
    nodeNy,
    pinnedEdges,
    existingPinnedRailRoutes,
    startRouteId,
    chainTraffic,
    economy.busiestTonnes,
    layRules,
    crossingTangent,
    continuingFirst,
    [...chainByPair.values()],
    memo,
  );
  // Train services are read off the finished track, not off the planning steps.
  // Triangles where lines meet at a wide angle (owner ruling 2026-11-19).
  const isInterchange = (id: number): boolean => {
    const s = settlementById.get(id);
    return !!s && (s.administrativeTier === 'capital' || (s.population >= RULES.majorPopulation && (s.administrativeTier === 'provincial' || waterPortIds.has(s.id))));
  };
  const chords = junctionTriangleChords(state, [...existingPinnedRailRoutes, ...emitted], startRouteId + emitted.length, isInterchange, {
    neighbourKm: RULES.neighbourKm,
    neighbourDetour: RULES.neighbourDetour,
    farKm: RULES.farKm,
    farDetour: RULES.farDetour,
    throughDeg: RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg,
  });
  emitted.push(...chords);
  // A spur no line can run onto: a stretch off a line to a dead end where a train off it would turn more than
  // a right angle onto every other track at its junction, read as the drawn tracks leave it 15 km out
  // (as the services read a junction). A line would end at a corner or turn back onto it (owner,
  // 2026-11-20: Wintella's spur at 113–116°, "agreed"; Amana's at right angles to the line it ended).
  // A triangle's curve does not make a spur a way on: Pukhov's spur ran at right angles off the
  // coast line at Suzdal with a triangle to Puts, "the same 90 degree turn terminus that Amana was";
  // nor does a junction with one other track (Kashaalassha's line turned 102° at Nerelagia) (owner,
  // 2026-11-20). A spur dropped takes its triangle's curves with it.
  {
    const chordSet = new Set<Route>(chords);
    const routesAt = new Map<number, Route[]>();
    for (const r of [...existingPinnedRailRoutes, ...emitted]) {
      if (chordSet.has(r)) continue;
      for (const id of [r.fromSettlementId, r.toSettlementId]) (routesAt.get(id) ?? routesAt.set(id, []).get(id)!).push(r);
    }
    const headingAt = (r: Route, id: number, km: number): [number, number] => {
      const st = settlementById.get(id)!;
      const c = r.coordinates;
      const n = c.length / 2;
      const fwd = (c[0]! - st.lon) ** 2 + (c[1]! - st.lat) ** 2 <= (c[2 * n - 2]! - st.lon) ** 2 + (c[2 * n - 1]! - st.lat) ** 2;
      const cos = detCos((st.lat * Math.PI) / 180);
      let v: [number, number] = [0, 0];
      for (let k = 1; k < n; k++) {
        const i = fwd ? k : n - 1 - k;
        v = [(c[2 * i]! - st.lon) * cos, c[2 * i + 1]! - st.lat];
        if (Math.hypot(v[0], v[1]) * 111 >= km) break;
      }
      const l = Math.hypot(v[0], v[1]) || 1;
      return [v[0] / l, v[1] / l];
    };
    const drop = new Set<Route>();
    for (const r of emitted) {
      if (chordSet.has(r)) continue;
      for (const [end, j] of [
        [r.fromSettlementId, r.toSettlementId],
        [r.toSettlementId, r.fromSettlementId],
      ] as const) {
        if ((routesAt.get(end)?.length ?? 0) !== 1 || spurExempt.has(end)) continue;
        const others = (routesAt.get(j) ?? []).filter((x) => x !== r && !drop.has(x));
        if (others.length < 1) continue;
        // At a capital, dropping the only other track off a 2-track terminus would leave a lone 2-station
        // ping-pong line; a capital may act as a head-on terminus instead.
        if (
          settlementById.get(j)!.administrativeTier === 'capital' &&
          others.length === 1 &&
          (routesAt.get(others[0]!.fromSettlementId === j ? others[0]!.toSettlementId : others[0]!.fromSettlementId)?.length ?? 0) === 1
        ) {
          continue;
        }
        const mine = headingAt(r, j, 15);
        // Carrying on from the spur into track x turns 180° less the angle between them.
        if (others.some((x) => { const h = headingAt(x, j, 15); return mine[0] * h[0] + mine[1] * h[1] <= 0; })) continue;
        report.skipped.push({ targetId: end, why: `spur ${settlementById.get(j)!.name}–${settlementById.get(end)!.name}: every way on turns over a right angle`, score: 0 });
        drop.add(r);
        // Its first step off the junction, so the next plan may join the town some other way.
        const path = r.cellPath;
        const jCell = settlementById.get(j)!.cellId;
        if (path && path.length >= 2) {
          const [a, b] = path[0] === jCell ? [path[0]!, path[1]!] : [path[path.length - 1]!, path[path.length - 2]!];
          for (let k = mesh.cellNeighborOffsets[a]!; k < mesh.cellNeighborOffsets[a + 1]!; k++) if (mesh.cellNeighborIds[k] === b) spurSteps.push({ end, he: k });
        }
        for (const x of chords) if (x.fromSettlementId === end || x.toSettlementId === end) drop.add(x);
      }
    }
    for (let i = emitted.length - 1; i >= 0; i--) if (drop.has(emitted[i]!)) emitted.splice(i, 1);
  }
  {
    // Passenger services read off the track, then trains a day for each and the goods services over the same track.
    const railRoutes = [...existingPinnedRailRoutes, ...emitted];
    const services = (): RailService[] => withServiceLevels(state, deriveRailServices(state, railRoutes, waterPortIds), railRoutes, waterPortIds, bulkIds);
    // Where the network is planned several times over, only the last plan's services are wanted
    // (nothing reads them between plans): the caller asks for them once it has its last plan.
    if (memo.servicesOnAsk) memo.servicesAsked = services;
    else state.railServices = services();
  }
  return { emitted };
}

export type PlanEmit = ReturnType<typeof planEmit>;
