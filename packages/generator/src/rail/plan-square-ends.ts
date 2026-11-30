// A line squared up to the stations it ends at and runs through.
import { detCos } from '../det-math.js';
import type { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { DEG_TO_RAD } from './rules.js';
import { squareSegment } from './square-segment.js';

/** What squaring one line reads at its stations: the end a stretch is drawn leaving by, the spur it must keep, the tracks it has there. */
function squareLine(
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
) {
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
  const cosSq = detCos(SQUARE_DEG * DEG_TO_RAD);
  const land = landComp[path[0]!]!;
  const segs = splitAtStations(path);
  let out: number[] = [path[0]!];
  /** Whether leaving station `st` to cell `nb` is within the square limit of its axis (true where it has none or no other track). */
  const squareAt = (st: number, nb: number): boolean => {
    const axis = g.stationAxis.get(st);
    if (!axis || (g.nodeNeighbors.get(st)?.size ?? 0) === 0) return true;
    const d = dirOf(st, nb);
    return Math.abs(d[0] * axis[0] + d[1] * axis[1]) >= cosSq;
  };
  /**
   * The end of station `st` a stretch heading for `sight` (its cell some way out) is drawn leaving by:
   * the end it heads for, or, nearly square to the axis, the end opposite the track it lines up with
   * best (the drawing's rule, below). Changing ends would change which lines trains run on to.
   */
  const drawnEnd = (st: number, sight: number): number => {
    const axis = g.stationAxis.get(st);
    if (!axis) return 0;
    const d = dirOf(st, sight);
    const along = d[0] * axis[0] + d[1] * axis[1];
    if (Math.abs(along) >= 0.5) return along >= 0 ? 1 : -1;
    let partner = -1;
    let bestCos = -Infinity;
    for (const t of g.nodeNeighbors.get(st) ?? []) {
      const c = -dot(d, dirOf(st, t));
      if (c > bestCos) (bestCos = c), (partner = t);
    }
    return partner >= 0 ? -g.sideOf(st, partner) : along >= 0 ? 1 : -1;
  };
  /**
   * Whether another line comes into `st` nearly square to its axis (heading 30 km out): its drawn
   * end follows the track it lines up with best, so turning this stretch could flip it onto
   * another line, and trains would run on where they did not.
   */
  const sideOnOther = (st: number): boolean => {
    const axis = g.stationAxis.get(st);
    if (!axis) return false;
    for (const l of linePaths) {
      if (l.path === path) continue;
      const i = l.path.indexOf(st);
      if (i < 0) continue;
      for (const cells of [l.path.slice(i + 1), l.path.slice(0, i).reverse()]) {
        if (cells.length === 0) continue;
        const sight = cells.find((c) => cellMeters(st, c) >= 30_000) ?? cells[cells.length - 1]!;
        const d = dirOf(st, sight);
        if (Math.abs(d[0] * axis[0] + d[1] * axis[1]) < 0.5) return true;
      }
    }
    return false;
  };
  /**
   * Whether another line's dead-end spur hangs at `st`: a spur is dropped where every way on turns more
   * than a right angle, so turning the tracks it would carry on onto could cost its town its rail
   * (Bixian: straightening the Yingzixiangz line left Jingxianyuji's spur at under a right angle).
   */
  const spurAt = (st: number): number => {
    // Only where the spur's one way on is this line (it is the station's only other track).
    if ((g.nodeNeighbors.get(st)?.size ?? 0) !== 1) return -1;
    for (const t of g.nodeNeighbors.get(st) ?? []) {
      let prev = st;
      let cur = t;
      let sight = -1;
      for (let k = 0; k < 64; k++) {
        if (sight < 0 && cellMeters(st, cur) >= 15_000) sight = cur;
        if (settlementCells.has(cur)) {
          if (cur !== st && (g.nodeNeighbors.get(cur)?.size ?? 0) === 1 && !path.includes(cur)) return sight >= 0 ? sight : cur;
          break;
        }
        const nbs = g.nodeNeighbors.get(cur);
        if (!nbs || nbs.size !== 2) break;
        const nx = [...nbs].find((x) => x !== prev);
        if (nx === undefined) break;
        prev = cur;
        cur = nx;
      }
    }
    return -1;
  };
  /** A re-route keeps a hanging spur's way on: 15 km out, this stretch and the spur stay at least 100° apart. */
  const SPUR_WAY_ON_COS = detCos(100 * DEG_TO_RAD);
  const keepsSpur = (st: number, cellsOut: ReadonlyArray<number>): boolean => {
    const sp = spurAt(st);
    if (sp < 0) return true;
    const mine = cellsOut.find((c) => cellMeters(st, c) >= 15_000) ?? cellsOut[cellsOut.length - 1]!;
    return dot(dirOf(st, mine), dirOf(st, sp)) <= SPUR_WAY_ON_COS;
  };
  /** Square at `st` and leaving by the end `end` the stretch was drawn leaving by. */
  const squareSameEnd = (st: number, nb: number, end: number): boolean => squareAt(st, nb) && (end === 0 || g.sideOf(st, nb) === end);
  /**
   * At a station only this line uses, the line runs on through it: the step to `nb` carries on from
   * its step on the other side (`other`, or none) within OWN_THROUGH_DEG (owner, 2026-11-22: "the rail
   * wiggles at each of the stations"; Kremenezhere: the Izbov line left 74° round from the Grov line).
   */
  const OWN_THROUGH_COS = detCos(45 * DEG_TO_RAD);
  /** Tracks this line has at station `st`: one where it ends there, two where it runs through. */
  const ownTracksAt = (st: number): number => (st === path[0] || st === path[path.length - 1] ? 1 : 2);
  /** Whether `st` then has just two tracks in all, so takes its axis from them as laid (not from its plan). */
  const twoTrack = (st: number): boolean => (g.nodeNeighbors.get(st)?.size ?? 0) + ownTracksAt(st) === 2;
  const throughOwn = (st: number, nb: number, other: number): boolean => {
    // The station then has two tracks in all: this line's on the other side, or another line's one
    // track where this line ends here (its axis is taken from the two as laid, so the line runs on).
    const tr = g.nodeNeighbors.get(st);
    const n0 = tr?.size ?? 0;
    const o = n0 === 0 ? other : n0 === 1 && other < 0 ? [...tr!][0]! : -1;
    return o < 0 || -dot(dirOf(st, nb), dirOf(st, o)) >= OWN_THROUGH_COS;
  };
  return { cosSq, land, segs, squareAt, drawnEnd, sideOnOther, spurAt, SPUR_WAY_ON_COS, keepsSpur, squareSameEnd, OWN_THROUGH_COS, ownTracksAt, twoTrack, throughOwn };
}

export type SquareLine = ReturnType<typeof squareLine>;

/** A line squared up to the stations it ends at and runs through. */
export function planSquareEnds(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, callsPart: PlanCalls, legsPart: PlanLegs,
  routeLinePart: PlanRouteLine, throughRunningPart: PlanThroughRunning, straightenPart: PlanStraighten,
) {
  const squareEnds = (path: ReadonlyArray<number>, g: PlanarRailGraphState, runOn = true): number[] => {
    const line = squareLine(args, reportPart, worldPart, pathsPart, callsPart, legsPart, routeLinePart, throughRunningPart, straightenPart, path, g);
    let out: number[] = [path[0]!];
    for (let si = 0; si < line.segs.length; si++) squareSegment(args, reportPart, worldPart, pathsPart, callsPart, legsPart, routeLinePart, throughRunningPart, straightenPart, path, g, runOn, line, out, si);
    if (new Set(out).size !== out.length) out = path.slice();
    return out;
  };
  return { squareEnds };
}

export type PlanSquareEnds = ReturnType<typeof planSquareEnds>;
