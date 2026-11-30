import { detAcos } from '../det-math.js';
import type { SquareSearch } from './square-search.js';
import type { SquareSegmentArgs } from './square-segment-args.js';
import type { SquareStretch, SquareWatch } from './square-segment.js';

/** Ways out along track already at the first station, and a run on beyond it where the line ends there. */
export function squareSeeds(given: SquareSegmentArgs, stretchPart: SquareStretch, watchPart: SquareWatch, searchPart: SquareSearch) {
  const { g, path, runOn, si } = given;
  const {
    JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, RUN_ON_SHARED_SHARE, TURN_COST_PER_RAD2, a, b,
    cellMeters, dirOf, dot, land, landComp, mesh, settlementCells, sqG, sqGen, sqPrev, sqStamp, squareSameEnd,
  } = stretchPart;
  const { intoStart, wasA } = watchPart;
  const { endZone, heap, runOnFar, stepCost, stepOk } = searchPart;
  // Or run out on a track along the axis to a junction and branch off there (the York pattern:
  // lines meet outside the station and run in together).
  const sqPrefix = new Map<number, number[]>();
  /** Cells along the track from `st` through its neighbour `t`, to the first station or junction (at most 3). */
  const trackCells = (st: number, t: number): number[] => {
    const cells: number[] = [];
    let prev = st;
    let cur = t;
    for (let k = 0; k < JUNCTION_MAX_SHARED_CELLS; k++) {
      if (settlementCells.has(cur) || landComp[cur] !== land) break;
      const nbs = g.nodeNeighbors.get(cur);
      if (!nbs || nbs.size !== 2) break;
      cells.push(cur);
      const nx = [...nbs].find((x) => x !== prev);
      if (nx === undefined) break;
      prev = cur;
      cur = nx;
    }
    return cells;
  };
  /** The track from `st` through `t` to the next station, where that station is the end of a line: [its plain cells, that station], or null. */
  const runToEnd = (st: number, t: number): [number[], number] | null => {
    const cells: number[] = [];
    let prev = st;
    let cur = t;
    for (let k = 0; k < 64; k++) {
      if (settlementCells.has(cur)) return cur !== st && (g.nodeNeighbors.get(cur)?.size ?? 0) === 1 ? [cells, cur] : null;
      const nbs = g.nodeNeighbors.get(cur);
      if (!nbs || nbs.size !== 2 || landComp[cur] !== land) return null;
      cells.push(cur);
      const nx = [...nbs].find((x) => x !== prev);
      if (nx === undefined) return null;
      prev = cur;
      cur = nx;
    }
    return null;
  };
  /**
   * Whether a train coming in to `st` on its track from `t` carries on through it onto another of its
   * tracks. Running on along that track to the end of a line is for a line that would otherwise turn
   * back at `st` (Abilley at Chaoxian, run on to Jing); where trains coming in that way carry on
   * through `st`, the line ends at `st` (owner, 2026-11-27: Dvarbhashti's line "should be making a
   * gentler turn left and terminating at Takeo", not running on to Kergui, the coast line's end).
   */
  const carriesThrough = (st: number, t: number): boolean => {
    for (const o of g.nodeNeighbors.get(st) ?? []) if (o !== t && dot(dirOf(t, st), dirOf(st, o)) >= MAX_STATION_TURN_COS) return true;
    return false;
  };
  /** A train through `st` can run onto its track to `t`: from `before` (or, with none, straight on from a track at the other end). */
  const throughOn = (st: number, t: number, before: number): boolean => {
    if (before >= 0) return dot(dirOf(before, st), dirOf(st, t)) >= MAX_STATION_TURN_COS;
    const side = g.sideOf(st, t);
    for (const o of g.nodeNeighbors.get(st) ?? []) {
      if (o === t || (side !== 0 && g.sideOf(st, o) === side)) continue;
      if (-dot(dirOf(st, o), dirOf(st, t)) >= g.startCos) return true;
    }
    return false;
  };
  for (const t of [...(g.nodeNeighbors.get(a) ?? [])].sort((x, y) => x - y)) {
    if (!squareSameEnd(a, t, wasA) || !throughOn(a, t, intoStart)) continue;
    // Where the line may run on along this track to the end of a line, it does not join it to turn
    // back into this station (Chaoxian: the Abilley line looped round onto the Jing track and back).
    if (si === 0 && a === path[0] && runToEnd(a, t)) continue;
    const along = trackCells(a, t);
    for (const j of along) for (let k = mesh.cellNeighborOffsets[j]!; k < mesh.cellNeighborOffsets[j + 1]!; k++) endZone.add(mesh.cellNeighborIds[k]!);
    let shared = 0;
    let prev = a;
    for (let k = 0; k < along.length; k++) {
      const j = along[k]!;
      shared += cellMeters(prev, j);
      const tdir = dirOf(prev, j);
      prev = j;
      for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
        const w = mesh.cellNeighborIds[he]!;
        if (w === b || !stepOk(j, w, he)) continue;
        const cos = dot(tdir, dirOf(j, w));
        if (cos < MAX_STATION_TURN_COS) continue;
        const c0 = stepCost(j, w, he);
        if (!Number.isFinite(c0)) continue;
        const turn = detAcos(Math.max(-1, Math.min(1, cos)));
        const g0 = shared * JUNCTION_SHARED_COST_SHARE + c0 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(j, w);
        if (sqStamp[he] === sqGen.now && sqG[he]! <= g0) continue;
        sqStamp[he] = sqGen.now;
        sqG[he] = g0;
        sqPrev[he] = -1;
        sqPrefix.set(he, [a, ...along.slice(0, k + 1)]);
        heap.push(he, g0 + cellMeters(w, b));
      }
    }
  }
  // A line that starts here may instead start at the far end of one of the station's tracks (the end
  // of a line), run in on it towards here and leave it at a junction before reaching the station.
  if (runOn && si === 0 && a === path[0]) {
    for (const t of [...(g.nodeNeighbors.get(a) ?? [])].sort((x, y) => x - y)) {
      const run = runToEnd(a, t);
      if (!run || carriesThrough(a, t)) continue;
      const [along, far] = run;
      runOnFar.push(far);
      const inward = [far, ...[...along].reverse()];
      for (let k = 0; k < along.length; k++) {
        const j = along[k]!;
        const idx = inward.indexOf(j);
        const pre0 = inward.slice(0, idx + 1);
        const tdir = dirOf(pre0[pre0.length - 2]!, j);
        const shared = pre0.reduce((m, c, q) => (q === 0 ? 0 : m + cellMeters(pre0[q - 1]!, c)), 0);
        for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
          const w = mesh.cellNeighborIds[he]!;
          if (w === b || w === a || !stepOk(j, w, he)) continue;
          const cos = dot(tdir, dirOf(j, w));
          if (cos < MAX_STATION_TURN_COS) continue;
          const c0 = stepCost(j, w, he);
          if (!Number.isFinite(c0)) continue;
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          const g0 = shared * RUN_ON_SHARED_SHARE + c0 + turn * turn * TURN_COST_PER_RAD2 * cellMeters(j, w);
          if (sqStamp[he] === sqGen.now && sqG[he]! <= g0) continue;
          sqStamp[he] = sqGen.now;
          sqG[he] = g0;
          sqPrev[he] = -1;
          sqPrefix.set(he, pre0);
          heap.push(he, g0 + cellMeters(w, b));
        }
      }
    }
  }
  return { carriesThrough, runToEnd, sqPrefix, throughOn, trackCells };
}

export type SquareSeeds = ReturnType<typeof squareSeeds>;

// Likewise into the far station: join a track along its axis a few cells out.
export type SqGoal = { suffix: number[]; extra: number; onward: [number, number]; mergeCos: number };
/** Ways in along track already at the far station, and a run on beyond it where the line ends there. */
export function squareGoals(
  given: SquareSegmentArgs, stretchPart: SquareStretch, watchPart: SquareWatch, searchPart: SquareSearch, seedsPart: SquareSeeds,
) {
  const { g, path, runOn, si } = given;
  const {
    JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, RUN_ON_SHARED_SHARE, b, cellMeters, dirOf, dot, mesh, segs, squareSameEnd,
  } = stretchPart;
  const { nextAfter, wasB } = watchPart;
  const { endZone, runOnFar } = searchPart;
  const { carriesThrough, runToEnd, throughOn, trackCells } = seedsPart;
  const sqGoal = new Map<number, SqGoal[]>();
  const addGoal = (j: number, g0: SqGoal): void => void (sqGoal.get(j) ?? sqGoal.set(j, []).get(j)!).push(g0);
  /** The suffix a stretch reaching a goal cell by half-edge `he` runs on with. */
  const sqChosen = new Map<number, number[]>();
  for (const t of [...(g.nodeNeighbors.get(b) ?? [])].sort((x, y) => x - y)) {
    if (!squareSameEnd(b, t, wasB)) continue;
    if (si === segs.length - 1 && b === path[path.length - 1] && runToEnd(b, t)) continue;
    if (nextAfter >= 0 ? dot(dirOf(t, b), dirOf(b, nextAfter)) < MAX_STATION_TURN_COS : !throughOn(b, t, -1)) continue;
    const along = trackCells(b, t);
    for (const j of along) for (let k = mesh.cellNeighborOffsets[j]!; k < mesh.cellNeighborOffsets[j + 1]!; k++) endZone.add(mesh.cellNeighborIds[k]!);
    let shared = 0;
    let prev = b;
    for (let k = 0; k < along.length; k++) {
      const j = along[k]!;
      shared += cellMeters(prev, j);
      prev = j;
      const suffix = [...along.slice(0, k).reverse(), b];
      addGoal(j, { suffix, extra: shared * JUNCTION_SHARED_COST_SHARE, onward: dirOf(j, suffix[0]!), mergeCos: MAX_STATION_TURN_COS });
    }
  }
  // A line that ends here may instead join one of the station's tracks facing away from it and run
  // on to the station at that track's far end, where that is the end of a line: it stops at the end
  // of a line rather than turning back into this one (owner, 2026-11-22: the Abilley line "running up
  // to, and stopping at, Jing ... stopping at the end of a line, less overlap, feels more straight").
  const meters = (p: ReadonlyArray<number>): number => p.reduce((m, c, k) => (k === 0 ? 0 : m + cellMeters(p[k - 1]!, c)), 0);
  if (runOn && si === segs.length - 1 && b === path[path.length - 1]) {
    for (const t of [...(g.nodeNeighbors.get(b) ?? [])].sort((x, y) => x - y)) {
      const run = runToEnd(b, t);
      if (!run || carriesThrough(b, t)) continue;
      const [along, far] = run;
      runOnFar.push(far);
      // Anywhere along it: the branch merges where it meets the track at a gentle angle.
      for (let k = 0; k < along.length; k++) {
        const j = along[k]!;
        const suffix = [...along.slice(k + 1), far];
        for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        addGoal(j, { suffix, extra: meters([j, ...suffix]) * RUN_ON_SHARED_SHARE, onward: dirOf(j, suffix[0]!), mergeCos: MAX_STATION_TURN_COS });
      }
    }
  }
  return { sqChosen, sqGoal };
}

export type SquareGoals = ReturnType<typeof squareGoals>;
