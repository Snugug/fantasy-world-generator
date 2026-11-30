import { detCos, detSin } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { stage1GradePenalty } from '../rail-economics.js';
import type { FindPathArgs } from './find-path-args.js';
import {
  DEG_TO_RAD,
  NEW_ONLY_HEURISTIC_SCALE,
  NEW_TRACK_HEURISTIC_SCALE,
  RAILWAY_ENGINEERING_RULES,
  STATION_CURVE_REFERENCE_RAD,
} from './rules.js';
import { createRailSearchScratch, growRailSearchScratch } from './search-types.js';

/** What the search was asked. */
export function findPathOptions(args: FindPathArgs) {
  const { opts, state } = args;
  const { meta, mesh, cells } = state;
  const goals = opts.goals;
  const corridor = opts.corridor;
  const area = opts.area;
  return { area, cells, corridor, goals, mesh, meta };
}

export type FindPathOptions = ReturnType<typeof findPathOptions>;

/** What one search prices its steps with: its scratch, the heuristic to its goals, and the cost of a step with its turn. */
export function findPathCosts(args: FindPathArgs, optionsPart: FindPathOptions) {
  const { goalCell, heMetrics, opts, railState, relaxedTurnPass, settlementCells, startCell } = args;
  const { corridor, goals, mesh, meta } = optionsPart;
  const allowEmergencyDivide = opts.allowEmergencyDivide === true;
  const blockedCell = opts.blockedCell;
  // A search state is a half-edge and how many of the line's calls lie behind it: the line is
  // searched as one alignment through its calls, under the same turn limits all the way.
  const totalHalfEdges = mesh.cellNeighborIds.length;
  const targets = goals ? [] : [...(opts.via ?? []), goalCell];
  const targetCount = targets.length;
  const targetIndex = new Map<number, number>();
  targets.forEach((c, i) => targetIndex.set(c, i));
  const activeScratch = opts.scratch ?? createRailSearchScratch(totalHalfEdges);
  growRailSearchScratch(activeScratch, totalHalfEdges * (targetCount + 1));
  activeScratch.gen++;
  const gen = activeScratch.gen;
  const { gScore, cameFrom, closed, stamp } = activeScratch;
  const { origin, distMeters, staticMultiplier, rawSlope } = heMetrics;
  const maxValidCode = relaxedTurnPass && allowEmergencyDivide ? 2 : 1;
  const open = new MinHeap();
  const cosGoalLat = detCos(mesh.cellLat[goals ? startCell : goalCell]! * DEG_TO_RAD);
  const heuristicDegToMeters = DEG_TO_RAD * meta.planetRadiusMeters * 0.94;
  const degreesBetween = (a: number, b: number): number =>
    Math.hypot((mesh.cellLon[a]! - mesh.cellLon[b]!) * cosGoalLat, mesh.cellLat[a]! - mesh.cellLat[b]!);
  /** Straight-line degrees still to run after reaching target i. */
  const beyondTarget = new Float64Array(targetCount);
  for (let i = targetCount - 2; i >= 0; i--) beyondTarget[i] = beyondTarget[i + 1]! + degreesBetween(targets[i]!, targets[i + 1]!);
  const { nodeNx, nodeNy } = railState;
  // Riding track already laid costs next to nothing, so in general little can be promised about
  // the cost left. A search kept to a corridor is for new track along it: there the cheapest rate
  // of new track is promised (a way that rides existing track instead may be missed).
  const heuristicScale = opts.newOnly
    ? NEW_ONLY_HEURISTIC_SCALE
    : corridor
    ? NEW_TRACK_HEURISTIC_SCALE
    : railState.edges.size > 0
      ? RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier
      : 0.62;
  // With a set of goals the search is new track only, so what is left costs at least the
  // straight way to the nearest of them at the cheapest rate new track is laid.
  const goalCells = goals ? [...goals.keys()] : [];
  const heuristic = (cell: number, behind: number): number =>
    goals
      ? goalHeuristic(cell)
      : behind >= targetCount
      ? 0
      : (degreesBetween(cell, targets[behind]!) + beyondTarget[behind]!) * heuristicDegToMeters * heuristicScale;
  const goalHeuristic = (cell: number): number => {
    let best = Infinity;
    const lon = mesh.cellLon[cell]!;
    const lat = mesh.cellLat[cell]!;
    for (let i = 0; i < goalCells.length; i++) {
      const g = goalCells[i]!;
      const dx = (lon - mesh.cellLon[g]!) * cosGoalLat;
      const dy = lat - mesh.cellLat[g]!;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
    return Math.sqrt(best) * heuristicDegToMeters * NEW_TRACK_HEURISTIC_SCALE;
  };
  const endRing = new Set<number>(railState.ringOf(startCell));
  for (const c of targets) for (const r of railState.ringOf(c)) endRing.add(r);
  const nearStation = (c: number): boolean => railState.stationRing[c] === 1 || endRing.has(c);
  const { steep } = heMetrics;
  const tunnel = opts.tunnel;
  const computeStepCost = (he: number, u: number, v: number, turnAngleRad: number, atStation: boolean = false): number => {
    // A tunnelled step holds the tunnel grade; the tunnel takes the rest of the height.
    const tunnelled = steep[he] === 1 && tunnel !== undefined && railState.builtHalfEdge[he] !== 1;
    const compSlope = tunnelled
      ? tunnel.grade
      : rawSlope[he]! *
        (1 + RAILWAY_ENGINEERING_RULES.curveGradeCompensationFactor * detSin(turnAngleRad * 0.5));
    const gradePenalty = stage1GradePenalty(compSlope, RAILWAY_ENGINEERING_RULES.steepGradeOnset);

    const isSharedEdge = railState.builtHalfEdge[he] === 1;
    if (isSharedEdge) {
      // Track, bridges, and earthworks are already built — pay operational haulage cost only!
      return (
        distMeters[he]! *
        (1 + compSlope * 4.5) *
        RAILWAY_ENGINEERING_RULES.sharedTrackCostMultiplier
      );
    }

    const curvePenalty =
      turnAngleRad > 0
        ? 1 +
          2.5 * Math.pow(turnAngleRad / (atStation ? STATION_CURVE_REFERENCE_RAD : Math.PI / 3), 2.5) +
          (turnAngleRad > RAILWAY_ENGINEERING_RULES.maxRunningDeflectionDeg * DEG_TO_RAD ? 9.0 : 0)
        : 1.0;

    let corridorFactor = 1.0;
    if (railState.nodes.has(u) && railState.nodes.has(v)) {
      corridorFactor = 55.0;
    } else if (nearStation(u) && nearStation(v)) {
      corridorFactor = 1.0;
    } else if (
      (!railState.nodes.has(v) && railState.nearRailNodeCount[v]! >= 2) ||
      (!railState.nodes.has(u) && railState.nearRailNodeCount[u]! >= 2) ||
      (railState.nearRailCell[u] === 1 &&
        railState.nearRailCell[v] === 1 &&
        !railState.nodes.has(u) &&
        !railState.nodes.has(v))
    ) {
      corridorFactor = RAILWAY_ENGINEERING_RULES.parallelCorridorPenalty;
    } else if (
      u !== startCell &&
      v !== goalCell &&
      !railState.nodes.has(u) &&
      !railState.nodes.has(v) &&
      (railState.railRingDist[u]! <= 2 || railState.railRingDist[v]! <= 2)
    ) {
      // 2-ring anti-parallel buffer: strongly discourage building a second parallel mainline 2 cells away!
      corridorFactor = 11.5;
    }

    const throughStation =
      (settlementCells.has(v) && !targetIndex.has(v)) || (settlementCells.has(u) && u !== startCell && !targetIndex.has(u));
    const stationSnap = throughStation ? 0.52 : 1.0;
    // Every metre climbed or descended costs as much as this many metres of level track, so a line
    // goes round high ground rather than up and over it when the way round is not much longer.
    const under = tunnelled ? tunnel.meters[he]! : 0;
    const climb =
      (tunnelled ? tunnel.grade * distMeters[he]! : heMetrics.climbMeters[he]!) *
      RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    return (
      ((distMeters[he]! - under) * staticMultiplier[he]! * gradePenalty * curvePenalty +
        under * (tunnelled ? tunnel.costPerMeter[he]! : 0) +
        climb) *
      corridorFactor *
      stationSnap
    );
  };
  return {
    allowEmergencyDivide, blockedCell, cameFrom, closed, computeStepCost, gScore, gen, heuristic, maxValidCode, nodeNx, nodeNy, open,
    origin, stamp, targetCount, targetIndex, totalHalfEdges,
  };
}

export type FindPathCosts = ReturnType<typeof findPathCosts>;
