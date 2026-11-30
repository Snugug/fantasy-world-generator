import { bulkExporterIds } from '../bulk-exporters.js';
import { createDrawnReadings, type FarRoundLimits } from '../rail-drawn-journeys.js';
import { computeDryLandComponents } from '../road-graph.js';
import { twinHalfEdge } from './drawn-steps.js';
import type { GenerateRailArgs } from './generate-args.js';
import { createRailPlanMemo, type PairProfiles } from './plan-memo.js';
import { planEngineeredRailRoutes } from './plan.js';
import type { RailPlanReport } from './report.js';
import { RAIL_PLAN_RULES, RAILWAY_ENGINEERING_RULES, type SpurStep } from './rules.js';
import type { Route } from '@fantasy-maps/core';

/** What the re-plans share: what is barred so far, the lands and borders, and how many rounds each remedy has had. */
export function replanState(args: GenerateRailArgs) {
  const { baseRoutes, existingPinnedRailRoutes, orderedSettlements, riverThreshold, startRouteId, state, tech, waterPortIds } = args;
  const landOf = computeDryLandComponents(state);
  const exporters = bulkExporterIds(state, landOf);
  // Bordering polities by landmass, `p:q:land` with p < q.
  const borders = new Set<string>();
  {
    const { mesh, cells } = state;
    for (let u = 0; u < mesh.cellCount; u++) {
      const pu = cells.polityId[u]!;
      if (pu <= 0 || landOf[u]! < 0) continue;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
        const v = mesh.cellNeighborIds[k]!;
        const pv = cells.polityId[v]!;
        if (pv > pu && landOf[v] === landOf[u]) borders.add(`${pu}:${pv}:${landOf[u]}`);
      }
    }
  }
  // The planner reads a step's grade between cell centres; the line is drawn on the ground the map
  // shows, where a step's fall can bunch into a few km (owner, 2026-11-20: grades are what the map
  // shows, ruling grade 3%). So each plan is drawn and measured on that ground, and a step where the
  // drawn line climbs too fast is barred and the network planned again, until none does. Each round
  // bars at least one more step, so it ends.
  // Likewise a spur dropped for leaving its line at more than a right angle: its first step is
  // barred so the next plan may join that town where a train can run on, or leave it off. A seat
  // (capital or provincial) whose spur was dropped, that no plan then joins another way and that a
  // line passes within two cells of keeps its spur: a line laid beside a seat calls there or keeps
  // clear of it, and the plan laid that line with the seat served.
  const barred = new Set<number>();
  const pairProfiles: PairProfiles = new Map();
  const exempt = new Set<number>();
  const stepsOf = new Map<number, number[]>();
  const noHomeSeats = new Set<number>();
  const seatsFirst = new Set<number>();
  const lateBanned = new Set<string>();
  const runOnFirst = new Set<string>();
  const crowdingLines = new Set<string>();
  const spurSteps: { now: SpurStep[] } = { now: [] };
  const memo = createRailPlanMemo();
  memo.servicesOnAsk = true;
  // Routes and settlements stay as they are while the network is planned: what the drawn readings work out of them is kept.
  const drawn = createDrawnReadings();
  /** Every line barred between plans, with its check and faults: put on the last plan's report. */
  const barredLog: NonNullable<RailPlanReport['barredLines']> = [];
  const plan = (): Route[] => {
    spurSteps.now = [];
    return planEngineeredRailRoutes(state, orderedSettlements, riverThreshold, startRouteId, existingPinnedRailRoutes, waterPortIds, baseRoutes, tech, barred, spurSteps.now, exempt, pairProfiles, noHomeSeats, seatsFirst, lateBanned, runOnFirst, crowdingLines, memo);
  };
  const served = (routes: ReadonlyArray<Route>): Set<number> => {
    const ids = new Set<number>();
    for (const r of [...existingPinnedRailRoutes, ...routes]) ids.add(r.fromSettlementId).add(r.toSettlementId);
    return ids;
  };
  const bar = (he: number, on: boolean): void => {
    const twin = twinHalfEdge(state, he);
    for (const x of twin >= 0 ? [he, twin] : [he]) (on ? barred.add(x) : barred.delete(x));
  };
  const byId = new Map(orderedSettlements.map((x) => [x.id, x]));
  /** Whether a line runs within two cells of settlement `id`. */
  const passedBeside = (id: number, routes: ReadonlyArray<Route>): boolean => {
    const { mesh } = state;
    const c = byId.get(id)!.cellId;
    const near = new Set<number>([c]);
    for (const ring of [0, 1]) {
      void ring;
      for (const u of [...near]) for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) near.add(mesh.cellNeighborIds[k]!);
    }
    return [...existingPinnedRailRoutes, ...routes].some((r) => r.cellPath?.some((x) => near.has(x)));
  };
  const ports = new Set<number>();
  for (const r of baseRoutes) if (r.medium === 'sea' || r.medium === 'river') ports.add(r.fromSettlementId).add(r.toSettlementId);
  const farLimits: FarRoundLimits = {
    neighbourKm: RAIL_PLAN_RULES.neighbourKm,
    neighbourDetour: RAIL_PLAN_RULES.neighbourDetour,
    farKm: RAIL_PLAN_RULES.farKm,
    farDetour: RAIL_PLAN_RULES.farDetour,
    throughDeg: RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg,
    majorPopulation: RAIL_PLAN_RULES.majorPopulation,
  };
  const seatHomeRounds = new Map<number, number>();
  const seatRounds = { now: 0 };
  const runOnRounds = { now: 0 };
  const movedRounds = { now: 0 };
  const crowdRounds = { now: 0 };
  const idleRounds = { now: 0 };
  const mainDetourRounds = { now: 0 };
  return {
    bar, barred, barredLog, borders, byId, crowdRounds, crowdingLines, drawn, exempt, exporters, farLimits, idleRounds, landOf,
    lateBanned, mainDetourRounds, memo, movedRounds, noHomeSeats, pairProfiles, passedBeside, plan, ports, runOnFirst, runOnRounds,
    seatHomeRounds, seatRounds, seatsFirst, served, spurSteps, stepsOf,
  };
}

export type ReplanState = ReturnType<typeof replanState>;
