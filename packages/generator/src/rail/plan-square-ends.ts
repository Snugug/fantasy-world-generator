import { detAcos, detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { isDryLandCell } from './dry-land.js';
import type { PlanarRailGraphState } from './graph.js';
import { halfEdgeProfile } from './half-edge-metrics.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanRouteLine } from './plan-route-line.js';
import type { PlanStraighten } from './plan-straighten.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { DEG_TO_RAD, RAILWAY_ENGINEERING_RULES } from './rules.js';
import type { Settlement } from '@fantasy-maps/core';

/** A line squared up to the stations it ends at and runs through. */
export function planSquareEnds(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, callsPart: PlanCalls, legsPart: PlanLegs,
  routeLinePart: PlanRouteLine, throughRunningPart: PlanThroughRunning, straightenPart: PlanStraighten,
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
  const squareEnds = (path: ReadonlyArray<number>, g: PlanarRailGraphState, runOn = true): number[] => {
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
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si]!;
      const n = seg.length - 1;
      const a = seg[0]!;
      const b = seg[n]!;
      const intoA = out.length >= 2 ? out[out.length - 2]! : -1;
      const afterB = si + 1 < segs.length ? segs[si + 1]![1]! : -1;
      if (
        n < 1 ||
        ((twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!)) && !hugsRiver(seg)) ||
        sideOnOther(a) ||
        sideOnOther(b)
      ) {
        out.push(...seg.slice(1));
        continue;
      }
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
      // A stretch through a tunnel the ground price cannot cost is left as it is.
      if (!Number.isFinite(oldCost)) {
        out.push(...seg.slice(1));
        continue;
      }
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
      // Likewise into the far station: join a track along its axis a few cells out.
      type SqGoal = { suffix: number[]; extra: number; onward: [number, number]; mergeCos: number };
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
      let bestSuffix: number[] | null = null;
      let bestHe = -1;
      while (heap.size > 0) {
        const top = heap.pop()!;
        const he = top.id;
        const gc = sqG[he]!;
        if (top.key - cellMeters(mesh.cellNeighborIds[he]!, b) > gc + 1e-6) continue;
        if (gc > budget) break;
        const v = mesh.cellNeighborIds[he]!;
        if (v === b) {
          bestHe = he;
          break;
        }
        // A junction cell is only ever reached by a branch joining the track there.
        const chosen = sqGoal.has(v) ? sqChosen.get(he) : undefined;
        if (chosen) {
          bestHe = he;
          bestSuffix = chosen;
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
      if (bestHe < 0) {
        out.push(...seg.slice(1));
        continue;
      }
      const r: number[] = [];
      let first = bestHe;
      for (let h = bestHe; h >= 0; h = sqPrev[h]!) (r.push(mesh.cellNeighborIds[h]!), (first = h));
      const pre = sqPrefix.get(first) ?? [a];
      r.push(...[...pre].reverse());
      r.reverse();
      if (bestSuffix) r.push(...bestSuffix);
      // Pulled tight between its square ends (the way it leaves and the way it comes in stay as found):
      // a re-routed stretch is a search's chain of cells, and drawn through every one it weaves
      // (owner, 2026-11-22: Pakanaskia's line "curving towards Okintelle then back out to curve back in").
      {
        // A station no other line uses has no axis to meet yet (it takes its axis from this line):
        // the stretch is pulled tight right into it.
        // So is one with a single other track, where the stretch then carries straight on from it (the
        // station takes its axis from the two as laid): Abilley, between Natchillicoo and Jing.
        // Only where the station then has just two tracks in all (this line's own, one or two, and the
        // others'): with more, it keeps the axis it was planned with, and the stretch must meet that.
        const ownAt = (st: number): number => (st === path[0] || st === path[path.length - 1] ? 1 : 2);
        const freeA = pre.length === 1 && (g.nodeNeighbors.get(a)?.size ?? 0) + ownAt(a) === 2;
        const freeB = !bestSuffix && (g.nodeNeighbors.get(b)?.size ?? 0) + ownAt(b) === 2;
        /**
         * Whether arriving at (or leaving) station `st` from cell `nb` carries on from its one other track,
         * if it has one, within the station limit and no more bent than the way found (`was`).
         */
        const carriesOn = (st: number, nb: number, was: number): boolean => {
          const tr = g.nodeNeighbors.get(st);
          if (!tr || tr.size === 0) return true;
          const o = dirOf(st, [...tr][0]!);
          const through = (c: number): number => -dot(dirOf(st, c), o);
          return through(nb) >= Math.min(cosSq, Math.max(MAX_STATION_TURN_COS, through(was)));
        };
        const i0 = freeA ? 0 : pre.length;
        const iLast = freeB ? r.length - 1 : r.length - 2 - (bestSuffix ? bestSuffix.length : 0);
        const tight: number[] = r.slice(0, i0 + 1);
        let i = i0;
        while (i < iLast) {
          let took = false;
          for (let j = iLast; j > i + 1; j--) {
            const line = rasterLine(r[i]!, r[j]!, 0);
            if (!line) continue;
            const used = new Set<number>([...tight, ...r.slice(j)]);
            let ok = true;
            for (let k = 1; k < line.length && ok; k++) {
              const he = halfEdgeOf(line[k - 1]!, line[k]!);
              if (he < 0 || (k < line.length - 1 && used.has(line[k]!)) || !stepOk(line[k - 1]!, line[k]!, he)) ok = false;
            }
            if (!ok || !(straightGroundCost(r[i]!, r[j]!) + riverCost(line, 0, line.length - 1) <= wayGroundCost(r, i, j) + riverCost(r, i, j))) continue;
            if (i === 0 && !carriesOn(a, line[1]!, r[1]!)) continue;
            if (j === r.length - 1 && !carriesOn(b, line[line.length - 2]!, r[r.length - 2]!)) continue;
            const prev = i === 0 ? intoStart : tight[tight.length - 2];
            if (prev !== undefined && prev >= 0 && dot(dirOf(prev, r[i]!), dirOf(r[i]!, line[1]!)) < (i === 0 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
            const after = j === r.length - 1 ? nextAfter : r[j + 1];
            if (after !== undefined && after >= 0 && dot(dirOf(line[line.length - 2]!, r[j]!), dirOf(r[j]!, after)) < (j === r.length - 1 ? MAX_STATION_TURN_COS : MAX_TURN_COS)) continue;
            tight.push(...line.slice(1));
            i = j;
            took = true;
            break;
          }
          if (!took) tight.push(r[++i]!);
        }
        tight.push(...r.slice(iLast + 1));
        if (new Set(tight).size === tight.length) r.splice(0, r.length, ...tight);
      }
      // No wandering: a stretch is no longer than 1.35 times the straight line between its stations
      // (the traceable-rail limit is 1.4), unless the way it replaces was longer still.
      const lenOf = (p: ReadonlyArray<number>): number => p.reduce((m2, c, k) => (k === 0 ? 0 : m2 + cellMeters(p[k - 1]!, c)), 0);
      const straightM = cellMeters(r[0]!, r[r.length - 1]!);
      const runsOn = r[0] !== seg[0] || r[r.length - 1] !== seg[n];
      // Re-routed only to keep off a river (its ends were square), it stays about as long as it was.
      const forRiverOnly =
        (twoTrack(a) ? throughOwn(a, seg[1]!, intoA) : squareAt(a, seg[1]!)) && (twoTrack(b) ? throughOwn(b, seg[n - 1]!, afterB) : squareAt(b, seg[n - 1]!));
      if (!runsOn && (lenOf(r) > Math.max(1.35 * straightM, lenOf(seg)) || (forRiverOnly && lenOf(r) > 1.1 * lenOf(seg)))) {
        out.push(...seg.slice(1));
        continue;
      }
      if (!keepsSpur(a, r.slice(1)) || !keepsSpur(b, r.slice(0, -1).reverse())) {
        out.push(...seg.slice(1));
        continue;
      }
      if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) {
        out.push(...seg.slice(1));
        continue;
      }
      if (si === 0) out[0] = r[0]!;
      out.push(...r.slice(1));
      // Laid again to meet its stations along their axes (or to keep off a river): the rule that shapes
      // it, for the report (owner rulings 2026-11-22). Under the stations it runs between as laid: a
      // stretch that runs on to the end of another line no longer starts (or ends) where it did.
      {
        const sa = settlementByCell.get(r[0]!)!.id;
        const sb = settlementByCell.get(r[r.length - 1]!)!.id;
        (report.notStraight ??= {})[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`] = forRiverOnly ? 'laid again to keep off a river' : 'laid again to meet its stations along their axes';
      }
    }
    if (new Set(out).size !== out.length) out = path.slice();
    return out;
  };
  return { squareEnds };
}

export type PlanSquareEnds = ReturnType<typeof planSquareEnds>;
