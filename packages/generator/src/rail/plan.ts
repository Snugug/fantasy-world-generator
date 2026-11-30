// One plan of the rail network, from the first trunk to the last branch.
import type { RailPlanArgs } from './plan-args.js';
import { planBranches } from './plan-branches.js';
import { planBuilt } from './plan-built.js';
import { planCalls } from './plan-calls.js';
import { planCorridor } from './plan-corridor.js';
import { planCrowding } from './plan-crowding.js';
import { planDefects } from './plan-defects.js';
import { planEconomy } from './plan-economy.js';
import { planEmit } from './plan-emit.js';
import { planGaps } from './plan-gaps.js';
import { planHours } from './plan-hours.js';
import { planLegSearch } from './plan-leg-search.js';
import { planLegs } from './plan-legs.js';
import { createRailPlanMemo, type PairProfiles, type RailPlanMemo } from './plan-memo.js';
import { planPaths } from './plan-paths.js';
import { planRelay } from './plan-relay.js';
import { planRouteLine } from './plan-route-line.js';
import { planSeats } from './plan-seats.js';
import { planSquareEnds } from './plan-square-ends.js';
import { planStraighten } from './plan-straighten.js';
import { planThroughRunning } from './plan-through-running.js';
import { planTidy } from './plan-tidy.js';
import { planTrunks } from './plan-trunks.js';
import { planReport, planWorld } from './plan-world.js';
import type { SpurStep } from './rules.js';
import type { Route, Settlement, TransportTechParams, WorldState } from '@fantasy-maps/core';

export function planEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  waterPortIds: ReadonlySet<number>,
  baseRoutes: ReadonlyArray<Route>,
  tech: TransportTechParams,
  barred: ReadonlySet<number>,
  spurSteps: SpurStep[],
  spurExempt: ReadonlySet<number>,
  pairProfiles: PairProfiles,
  /** Seats whose home (or late) line made a journey far round on the drawn track: no such line is laid for them. */
  noHomeSeats: ReadonlySet<number> = new Set(),
  /** Provincial seats a smaller place of theirs was put before in an earlier plan: joined in the second pass. */
  seatsFirst: ReadonlySet<number> = new Set(),
  /** `seat>station`: a second-pass line from the seat to that station made a journey far round when drawn. */
  lateBanned: ReadonlySet<string> = new Set(),
  /** `end>station`: line ends that stopped short of a station in an earlier plan, run on to it in a second try. */
  runOnFirst: ReadonlySet<string> = new Set(),
  /** `a:b` (station ids, a < b): lines between these ends crowded a station on the drawn track in an earlier plan, not laid. */
  crowdingLines: ReadonlySet<string> = new Set(),
  memo: RailPlanMemo = createRailPlanMemo(),
): Route[] {
  const args: RailPlanArgs = {
    state, orderedSettlements, riverThreshold, startRouteId, existingPinnedRailRoutes, waterPortIds, baseRoutes, tech, barred, spurSteps,
    spurExempt, pairProfiles, noHomeSeats, seatsFirst, lateBanned, runOnFirst, crowdingLines, memo,
  };
  const reportPart = planReport(args);
  if (orderedSettlements.length < 2) return [];
  const worldPart = planWorld(args, reportPart);
  const pathsPart = planPaths(args, reportPart, worldPart);
  const defectsPart = planDefects(reportPart, worldPart, pathsPart);
  const economyPart = planEconomy(args, reportPart, worldPart, pathsPart);
  const callsPart = planCalls(args, reportPart, worldPart, pathsPart, defectsPart, economyPart);
  const corridorPart = planCorridor(args, reportPart, worldPart, pathsPart, defectsPart, economyPart, callsPart);
  const legsPart = planLegs(args, reportPart, worldPart, pathsPart, defectsPart, economyPart, callsPart, corridorPart);
  const legSearchPart = planLegSearch(reportPart, worldPart, pathsPart, callsPart, corridorPart, legsPart);
  const routeLinePart = planRouteLine(args, reportPart, worldPart, economyPart, callsPart, legsPart, legSearchPart);
  const hoursPart = planHours(args, worldPart, economyPart, callsPart, corridorPart, routeLinePart);
  const crowdingPart = planCrowding(worldPart, economyPart, callsPart, corridorPart, routeLinePart);
  const throughRunningPart = planThroughRunning(args, reportPart, worldPart, economyPart, callsPart, corridorPart, legsPart, routeLinePart, crowdingPart);
  const straightenPart = planStraighten(args, reportPart, worldPart, pathsPart, callsPart, legsPart, throughRunningPart);
  const squareEndsPart = planSquareEnds(args, reportPart, worldPart, pathsPart, callsPart, legsPart, routeLinePart, throughRunningPart, straightenPart);
  const trunksPart = planTrunks(args, reportPart, worldPart, economyPart, callsPart, corridorPart, legsPart, routeLinePart, hoursPart, throughRunningPart);
  const branchesPart = planBranches(args, reportPart, worldPart, pathsPart, economyPart, callsPart, corridorPart, legsPart, routeLinePart, hoursPart, crowdingPart, throughRunningPart, trunksPart);
  const seatsPart = planSeats(args, reportPart, worldPart, economyPart, callsPart, corridorPart, legsPart, routeLinePart, hoursPart, crowdingPart, throughRunningPart, trunksPart);
  const gapsPart = planGaps(args, reportPart, worldPart, pathsPart, economyPart, callsPart, corridorPart, legsPart, routeLinePart, crowdingPart, throughRunningPart, trunksPart);
  const relayPart = planRelay(args, reportPart, worldPart, pathsPart, callsPart, corridorPart, legsPart, routeLinePart, throughRunningPart, straightenPart, gapsPart);
  const tidyPart = planTidy(args, reportPart, worldPart, economyPart, callsPart, legsPart, routeLinePart, throughRunningPart, branchesPart, gapsPart, relayPart);
  const builtPart = planBuilt(args, reportPart, worldPart, pathsPart, economyPart, corridorPart, legsPart, routeLinePart, throughRunningPart, straightenPart, squareEndsPart, relayPart);
  const { builtGraph } = builtPart;
  if (builtGraph.edges.size === 0) return [];
  const emitPart = planEmit(args, reportPart, worldPart, economyPart, callsPart, routeLinePart, builtPart);
  const { emitted } = emitPart;
  return emitted;
}
