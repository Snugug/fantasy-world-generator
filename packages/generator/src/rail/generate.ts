// Plans the rail network, reads it as drawn, and plans it again while a rule fails on the drawn track.
import type { GenerateRailArgs } from './generate-args.js';
import { replanChecks } from './replan-checks.js';
import { replanLoop } from './replan-loop.js';
import { replanMainLines } from './replan-main-lines.js';
import { replanState } from './replan-state.js';
import { railPlanReports } from './report.js';
import type { Route, Settlement, TransportTechParams, WorldState } from '@fantasy-maps/core';

/**
 * Rail network as lines through stations (rail rework, design §10).
 * - Stations are existing settlements. A settlement whose cell the track passes is a station, and
 *   one route is emitted per stretch of track between two consecutive stations.
 * - Tracks join or part only at a station: new track may meet existing track only at a settlement
 *   cell, and outside settlements every track cell has exactly two track neighbours.
 * - Lines are planned in order: bulk exporters to the nearest port or river port (may stand alone);
 *   each capital (or, on a landmass without its capital, its largest port) to its polity's large
 *   settlements by gravity; to its ports and frontier towns; bordering networks joined at their
 *   nearest stations; finally any remaining pieces on a landmass joined, so each landmass has one
 *   network plus standalone bulk lines. Every non-bulk line starts at a station on the network.
 * - A line calls at towns near its course when the detour is small, and never passes a town in the
 *   next cell without calling there.
 * Rail does not read roads.
 */
export function generateEngineeredRailRoutes(
  state: WorldState,
  orderedSettlements: ReadonlyArray<Settlement>,
  riverThreshold: number,
  startRouteId: number,
  existingPinnedRailRoutes: ReadonlyArray<Route>,
  waterPortIds: ReadonlySet<number>,
  baseRoutes: ReadonlyArray<Route>,
  tech: TransportTechParams,
  simulatePostRailBase?: (base: ReadonlyArray<Route>, rail: ReadonlyArray<Route>) => Route[],
): Route[] {
  const args: GenerateRailArgs = {
    state, orderedSettlements, riverThreshold, startRouteId, existingPinnedRailRoutes, waterPortIds, baseRoutes, tech,
    simulatePostRailBase,
  };
  const statePart = replanState(args);
  const checksPart = replanChecks(args, statePart);
  const mainLinesPart = replanMainLines(args, statePart, checksPart);
  const loopPart = replanLoop(args, statePart, checksPart, mainLinesPart);
  const finalReport = railPlanReports.get(state);
  const { barredLog } = statePart;
  if (finalReport && barredLog.length > 0) finalReport.barredLines = barredLog;
  const { memo } = statePart;
  // The services of the plan kept (see RailPlanMemo.servicesOnAsk).
  if (memo.servicesAsked) state.railServices = memo.servicesAsked();
  const { out } = loopPart;
  return out.now;
}
