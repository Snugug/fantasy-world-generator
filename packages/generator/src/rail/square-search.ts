import { detAcos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { isDryLandCell } from './dry-land.js';
import { halfEdgeProfile } from './half-edge-metrics.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import type { SquareGoals } from './square-seeds.js';
import type { SquareSegmentArgs } from './square-segment-args.js';
import type { SquareStretch, SquareWatch } from './square-segment.js';

/** The search for a square way: the ground it may cross, what a step costs, and its first steps out of the station. */
export function squareSearch(given: SquareSegmentArgs, stretchPart: SquareStretch, watchPart: SquareWatch) {
  const { g } = given;
  const {
    PARALLEL_COST, RIVER_CELL_COST_M, SQUARE_COST_SHARE, a, b, cellKm, cellMeters, groundCostOf, heMetrics, land, landComp,
    leavesStation, mesh, riverOfCell, settlementCells, sqG, sqGen, sqPrev, sqStamp, squareSameEnd, state, stationCellsAll, throughOwn,
    twoTrack,
  } = stretchPart;
  const { intoStart, oldCost, own, wasA } = watchPart;
  const budget = SQUARE_COST_SHARE * oldCost;
  const direct = cellMeters(a, b);
  /** Far stations a line may run on to (the ends of lines it may join), whose way is searched too. */
  const runOnFar: number[] = [];
  const inEllipse = (c: number): boolean =>
    cellMeters(a, c) + cellMeters(c, b) <= 1.5 * direct + 2 * cellKm * 1000 ||
    runOnFar.some((f) => {
      const other = f === a || cellMeters(f, a) > cellMeters(f, b) ? a : b;
      return cellMeters(other, c) + cellMeters(c, f) <= 1.5 * cellMeters(other, f) + 2 * cellKm * 1000;
    });
  const stepOk = (u: number, v: number, he: number): boolean => {
    if (landComp[v] !== land || heMetrics.ensure(he) !== 1 || heMetrics.steep[he] === 1) return false;
    if (g.wouldCrossExisting(he, u, v)) return false;
    if (v === b) return true;
    if (settlementCells.has(v) || g.nodes.has(v) || own.has(v) || !inEllipse(v)) return false;
    // Beside other track only near the stretch's ends and junctions, where a branch parts from
    // the track it leaves (as the line search allows); a cell further off costs as parallel track.
    if (g.railRingDist[v] === 1 && g.stationRing[v] !== 1 && !endZone.has(v)) return false;
    for (let h2 = mesh.cellNeighborOffsets[v]!; h2 < mesh.cellNeighborOffsets[v + 1]!; h2++) {
      const nb = mesh.cellNeighborIds[h2]!;
      if (settlementCells.has(nb) && !stationCellsAll.now.has(nb)) return false;
    }
    return true;
  };
  const endZone = new Set<number>();
  for (const c0 of [a, b]) {
    let front = [c0];
    endZone.add(c0);
    for (let ring = 0; ring < 3; ring++) {
      const next: number[] = [];
      for (const c of front) {
        for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (!endZone.has(nb)) (endZone.add(nb), next.push(nb));
        }
      }
      front = next;
    }
  }
  const stepCost = (u: number, v: number, he: number): number =>
    (!isDryLandCell(state, u) || !isDryLandCell(state, v) ? cellMeters(u, v) * RAILWAY_ENGINEERING_RULES.bridgeCostFactor : groundCostOf(halfEdgeProfile(state, he, u, v))) *
    (v !== b && g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1 ? PARALLEL_COST : 1) +
    (v !== b && v !== a && riverOfCell[v]! >= 0 ? RIVER_CELL_COST_M : 0);
  sqGen.now++;
  const heap = new MinHeap();
  for (let he = mesh.cellNeighborOffsets[a]!; he < mesh.cellNeighborOffsets[a + 1]!; he++) {
    const w = mesh.cellNeighborIds[he]!;
    if (!stepOk(a, w, he) || !(twoTrack(a) ? throughOwn(a, w, intoStart) : squareSameEnd(a, w, wasA)) || !leavesStation(a, w, intoStart, g)) continue;
    const c0 = stepCost(a, w, he);
    if (!Number.isFinite(c0)) continue;
    sqStamp[he] = sqGen.now;
    sqG[he] = c0;
    sqPrev[he] = -1;
    heap.push(he, c0 + cellMeters(w, b));
  }
  return { budget, endZone, heap, runOnFar, stepCost, stepOk };
}

export type SquareSearch = ReturnType<typeof squareSearch>;

/** Runs the search to the cheapest square arrival. */
export function squareSearchRun(
  given: SquareSegmentArgs, stretchPart: SquareStretch, watchPart: SquareWatch, searchPart: SquareSearch, goalsPart: SquareGoals,
) {
  const { g } = given;
  const {
    MAX_STATION_TURN_COS, MAX_TURN_COS, TURN_COST_PER_RAD2, b, cellMeters, dirOf, dot, heMetrics, leavesStation, mesh, sqG, sqGen,
    sqPrev, sqStamp, squareSameEnd, throughOwn, twoTrack,
  } = stretchPart;
  const { nextAfter, wasB } = watchPart;
  const { budget, heap, stepCost, stepOk } = searchPart;
  const { sqChosen, sqGoal } = goalsPart;
  const bestSuffix: { now: number[] | null } = { now: null };
  const bestHe = { now: -1 };
  while (heap.size > 0) {
    const top = heap.pop()!;
    const he = top.id;
    const gc = sqG[he]!;
    if (top.key - cellMeters(mesh.cellNeighborIds[he]!, b) > gc + 1e-6) continue;
    if (gc > budget) break;
    const v = mesh.cellNeighborIds[he]!;
    if (v === b) {
      bestHe.now = he;
      break;
    }
    // A junction cell is only ever reached by a branch joining the track there.
    const chosen = sqGoal.has(v) ? sqChosen.get(he) : undefined;
    if (chosen) {
      bestHe.now = he;
      bestSuffix.now = chosen;
      break;
    }
    const u = heMetrics.origin[he]!;
    const din = dirOf(u, v);
    for (let h2 = mesh.cellNeighborOffsets[v]!; h2 < mesh.cellNeighborOffsets[v + 1]!; h2++) {
      const w = mesh.cellNeighborIds[h2]!;
      const jgs = sqGoal.get(w);
      if (jgs && w !== b) {
        for (const jg of jgs) {
          const cj = dot(dirOf(v, w), jg.onward);
          if (cj < jg.mergeCos || g.wouldCrossExisting(h2, v, w) || dot(din, dirOf(v, w)) < MAX_TURN_COS) continue;
          const c1 = stepCost(v, w, h2);
          const tj = detAcos(Math.max(-1, Math.min(1, cj)));
          const ng = gc + c1 + jg.extra + tj * tj * TURN_COST_PER_RAD2 * cellMeters(v, w);
          if (Number.isFinite(ng) && (sqStamp[h2] !== sqGen.now || sqG[h2]! > ng)) {
            sqStamp[h2] = sqGen.now;
            sqG[h2] = ng;
            sqPrev[h2] = he;
            sqChosen.set(h2, jg.suffix);
            heap.push(h2, ng);
          }
        }
        continue;
      }
      if (w === u || !stepOk(v, w, h2)) continue;
      const cos = dot(din, dirOf(v, w));
      if (cos < MAX_TURN_COS) continue;
      if (w === b) {
        // Into the far station: square to its axis, fitting its tracks, facing on to the next call.
        if (!(twoTrack(b) ? throughOwn(b, v, nextAfter) : squareSameEnd(b, v, wasB)) || !leavesStation(b, v, -1, g)) continue;
        if (nextAfter >= 0 && dot(dirOf(v, b), dirOf(b, nextAfter)) < MAX_STATION_TURN_COS) continue;
      }
      const c1 = stepCost(v, w, h2);
      if (!Number.isFinite(c1)) continue;
      const turn = detAcos(Math.max(-1, Math.min(1, cos)));
      const ng = gc + c1 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(v, w);
      if (sqStamp[h2] === sqGen.now && sqG[h2]! <= ng) continue;
      sqStamp[h2] = sqGen.now;
      sqG[h2] = ng;
      sqPrev[h2] = he;
      heap.push(h2, ng + cellMeters(w, b));
    }
  }
  return { bestHe, bestSuffix };
}

export type SquareSearchRun = ReturnType<typeof squareSearchRun>;
