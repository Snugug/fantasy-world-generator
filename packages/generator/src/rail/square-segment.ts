// One stretch of a line laid again square to the stations at its ends.
import type { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { SquareLine } from './plan-square-ends.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { squarePath } from './square-path.js';
import { squareSearch, squareSearchRun } from './square-search.js';
import { squareGoals, squareSeeds } from './square-seeds.js';
import type { SquareSegmentArgs } from './square-segment-args.js';
import type { Settlement } from '@fantasy-maps/core';

/** One stretch of a line, between two of its stations, laid again square to both where a way within the cost allows. */
export function squareSegment(
  args: RailPlanArgs,
  reportPart: PlanReport,
  worldPart: PlanWorld,
  pathsPart: PlanPaths,
  callsPart: PlanCalls,
  legsPart: PlanLegs,
  routeLinePart: PlanRouteLine,
  throughRunningPart: PlanThroughRunning,
  straightenPart: PlanStraighten,
  path: ReadonlyArray<number>,
  g: PlanarRailGraphState,
  runOn: boolean,
  line: SquareLine,
  out: number[],
  si: number,
): void {
  const given: SquareSegmentArgs = {
    args, reportPart, worldPart, pathsPart, callsPart, legsPart, routeLinePart, throughRunningPart, straightenPart, path, g, runOn, line,
    out, si,
  };
  const stretchPart = squareStretch(given);
  const { a, afterB, b, hugsRiver, intoA, n, seg, sideOnOther, squareAt, throughOwn, twoTrack } = stretchPart;
  if (
    n < 1 ||
    ((twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!)) && !hugsRiver(seg)) ||
    sideOnOther(a) ||
    sideOnOther(b)
  ) {
    out.push(...seg.slice(1));
    return;
  }
  const watchPart = squareWatch(given, stretchPart);
  const { oldCost } = watchPart;
  // A stretch through a tunnel the ground price cannot cost is left as it is.
  if (!Number.isFinite(oldCost)) {
    out.push(...seg.slice(1));
    return;
  }
  const searchPart = squareSearch(given, stretchPart, watchPart);
  const seedsPart = squareSeeds(given, stretchPart, watchPart, searchPart);
  const goalsPart = squareGoals(given, stretchPart, watchPart, searchPart, seedsPart);
  const searchRunPart = squareSearchRun(given, stretchPart, watchPart, searchPart, goalsPart);
  const { bestHe } = searchRunPart;
  if (bestHe.now < 0) {
    out.push(...seg.slice(1));
    return;
  }
  const pathPart = squarePath(given, stretchPart, watchPart, searchPart, seedsPart, searchRunPart);
  const { cellMeters } = stretchPart;
  // No wandering: a stretch is no longer than 1.35 times the straight line between its stations
  // (the traceable-rail limit is 1.4), unless the way it replaces was longer still.
  const lenOf = (p: ReadonlyArray<number>): number => p.reduce((m2, c, k) => (k === 0 ? 0 : m2 + cellMeters(p[k - 1]!, c)), 0);
  const { r } = pathPart;
  const straightM = cellMeters(r[0]!, r[r.length - 1]!);
  const runsOn = r[0] !== seg[0] || r[r.length - 1] !== seg[n];
  // Re-routed only to keep off a river (its ends were square), it stays about as long as it was.
  const forRiverOnly =
    (twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!));
  if (!runsOn && (lenOf(r) > Math.max(1.35 * straightM, lenOf(seg)) || (forRiverOnly && lenOf(r) > 1.1 * lenOf(seg)))) {
    out.push(...seg.slice(1));
    return;
  }
  const { keepsSpur } = stretchPart;
  if (!keepsSpur(a, r.slice(1)) || !keepsSpur(b, r.slice(0, -1).reverse())) {
    out.push(...seg.slice(1));
    return;
  }
  const { callLimit, watch } = watchPart;
  const { kmToPath } = stretchPart;
  if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) {
    out.push(...seg.slice(1));
    return;
  }
  if (si === 0) out[0] = r[0]!;
  out.push(...r.slice(1));
  const { report, settlementByCell } = stretchPart;
  // Laid again to meet its stations along their axes (or to keep off a river): the rule that shapes
  // it, for the report (owner rulings 2026-11-22). Under the stations it runs between as laid: a
  // stretch that runs on to the end of another line no longer starts (or ends) where it did.
  {
    const sa = settlementByCell.get(r[0]!)!.id;
    const sb = settlementByCell.get(r[r.length - 1]!)!.id;
    (report.notStraight ??= {})[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`] = forRiverOnly ? 'laid again to keep off a river' : 'laid again to meet its stations along their axes';
  }
}

/** The stretch, its two stations, and what the plan gives to square it with. */
export function squareStretch(given: SquareSegmentArgs) {
  const {
    args, callsPart, legsPart, line, out, pathsPart, reportPart, routeLinePart, si, straightenPart, throughRunningPart, worldPart,
  } = given;
  const { state, waterPortIds } = args;
  const { mesh, report } = reportPart;
  const { dist, halfEdgeOf, heMetrics, landComp, settlementByCell, settlementCells, splitAtStations } = worldPart;
  const { cellMeters } = pathsPart;
  const { RULES, cellKm, isCallingPlace, kmToPath, settlementsOnLand } = callsPart;
  const {
    JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, MAX_TURN_COS, PARALLEL_COST, TURN_COST_PER_RAD2, dirOf,
    dot,
  } = legsPart;
  const { linePaths } = routeLinePart;
  const { rasterLine, stationCellsAll } = throughRunningPart;
  const {
    RIVER_CELL_COST_M, RUN_ON_SHARED_SHARE, SQUARE_COST_SHARE, SQUARE_DEG, groundCostOf, hugsRiver, leavesStation, riverCost,
    riverOfCell, sqG, sqGen, sqPrev, sqStamp, straightGroundCost, wayGroundCost,
  } = straightenPart;
  const { cosSq, land, segs, squareAt, drawnEnd, sideOnOther, spurAt, SPUR_WAY_ON_COS, keepsSpur, squareSameEnd, OWN_THROUGH_COS, ownTracksAt, twoTrack, throughOwn } = line;
  const seg = segs[si]!;
  const n = seg.length - 1;
  const a = seg[0]!;
  const b = seg[n]!;
  const intoA = out.length >= 2 ? out[out.length - 2]! : -1;
  const afterB = si + 1 < segs.length ? segs[si + 1]![1]! : -1;
  return {
    JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, MAX_TURN_COS, PARALLEL_COST, RIVER_CELL_COST_M, RULES,
    RUN_ON_SHARED_SHARE, SQUARE_COST_SHARE, TURN_COST_PER_RAD2, a, afterB, b, cellKm, cellMeters, cosSq, dirOf, dist, dot, drawnEnd,
    groundCostOf, halfEdgeOf, heMetrics, hugsRiver, intoA, isCallingPlace, keepsSpur, kmToPath, land, landComp, leavesStation, mesh, n,
    rasterLine, report, riverCost, riverOfCell, seg, segs, settlementByCell, settlementCells, settlementsOnLand, sideOnOther, sqG, sqGen,
    sqPrev, sqStamp, squareAt, squareSameEnd, state, stationCellsAll, straightGroundCost, throughOwn, twoTrack, waterPortIds,
    wayGroundCost,
  };
}

export type SquareStretch = ReturnType<typeof squareStretch>;

/** What the stretch was drawn leaving by, the places a new way must not pass, and what the way it has costs. */
export function squareWatch(given: SquareSegmentArgs, stretchPart: SquareStretch) {
  const { out, path, si } = given;
  const {
    RULES, a, b, cellKm, cellMeters, dist, drawnEnd, isCallingPlace, kmToPath, land, n, riverCost, seg, segs, settlementByCell,
    settlementsOnLand, stationCellsAll, waterPortIds, wayGroundCost,
  } = stretchPart;
  const own = new Set<number>([...out, ...path]);
  for (const c of seg) own.delete(c);
  const intoStart = out.length >= 2 ? out[out.length - 2]! : -1;
  const nextAfter = si + 1 < segs.length ? segs[si + 1]![1]! : -1;
  // The end of a station a stretch leaves by is the side it heads for some way out (as drawn).
  const sightOf = (st: number, cells: ReadonlyArray<number>): number => cells.find((c) => cellMeters(st, c) >= 30_000) ?? cells[cells.length - 1]!;
  const wasA = drawnEnd(a, sightOf(a, seg.slice(1)));
  const wasB = drawnEnd(b, sightOf(b, seg.slice(0, -1).reverse()));
  const reachKm = cellMeters(a, b) / 1000 + RULES.majorCallKm + cellKm;
  const callLimit = (x: Settlement): number =>
    x.administrativeTier === 'capital' || (x.population >= RULES.majorPopulation && (x.administrativeTier === 'provincial' || waterPortIds.has(x.id))) ? RULES.majorCallKm : RULES.callPlanKm;
  const watch = (settlementsOnLand.get(land) ?? []).filter(
    (x) => isCallingPlace(x) && !stationCellsAll.now.has(x.cellId) && dist(x, settlementByCell.get(a)!) / 1000 < reachKm && kmToPath(x.lon, x.lat, seg) >= callLimit(x),
  );
  const oldCost = wayGroundCost(seg, 0, n) + riverCost(seg, 0, n);
  return { callLimit, intoStart, nextAfter, oldCost, own, wasA, wasB, watch };
}

export type SquareWatch = ReturnType<typeof squareWatch>;
