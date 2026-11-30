import { stage1GradePenalty } from '../rail-economics.js';
import { type GroundProfile, groundProfileOfPiece } from '../rail-ground.js';
import { findNearestCell } from '../voronoi-geom.js';
import { edgeKey, isDryLandCell } from './dry-land.js';
import type { PlanarRailGraphState } from './graph.js';
import { halfEdgeProfile } from './half-edge-metrics.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanLegs } from './plan-legs.js';
import { GROUND_PROFILE_OPTS } from './plan-memo.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanThroughRunning } from './plan-through-running.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { RAILWAY_ENGINEERING_RULES } from './rules.js';
import { REFUSED } from './search-types.js';
import { elevationPenaltyOf } from './step-ground.js';
import type { Settlement } from '@fantasy-maps/core';

/** A laid line straightened: detours skipped and the path pulled tight where the ground allows. */
export function planStraighten(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, callsPart: PlanCalls, legsPart: PlanLegs,
  throughRunningPart: PlanThroughRunning,
) {
  const { memo, state, waterPortIds } = args;
  const { mesh, report } = reportPart;
  const { dist, halfEdgeOf, heMetrics, landComp, settlementByCell, settlementCells, splitAtStations } = worldPart;
  const { cellMeters } = pathsPart;
  const { RULES, cellKm, isCallingPlace, kmToPath, lonLatOf, settlementsOnLand } = callsPart;
  const { COS_OWN_CELL, MAX_STATION_TURN_COS, admit, dirOf, dot } = legsPart;
  const { rasterLine, stationCellsAll } = throughRunningPart;
  const pieceOk = (cellsP: ReadonlyArray<number>, own: ReadonlySet<number>, land: number, g: PlanarRailGraphState): boolean => {
    for (let k = 1; k < cellsP.length; k++) {
      const u = cellsP[k - 1]!;
      const v = cellsP[k]!;
      const he = halfEdgeOf(u, v);
      if (he < 0) return false;
      if (landComp[v] !== land || heMetrics.ensure(he) !== 1) return false;
      if (heMetrics.steep[he] === 1) return false;
      if (g.wouldCrossExisting(he, u, v)) return false;
      if (k < cellsP.length - 1) {
        if (settlementCells.has(v)) return false;
        if (g.nodes.has(v)) return false;
        if (own.has(v)) return false;
        // No track within two cells of other track away from stations (rail-traceable), and none
        // next to a settlement that is not a station (a line calls or stays clear).
        if (g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1) return false;
        for (let he2 = mesh.cellNeighborOffsets[v]!; he2 < mesh.cellNeighborOffsets[v + 1]!; he2++) {
          const nb = mesh.cellNeighborIds[he2]!;
          if (settlementCells.has(nb) && !stationCellsAll.now.has(nb)) return false;
        }
      }
    }
    return true;
  };
  /** Which track rule a straight piece breaks first (pieceOk's reasons), for reports. */
  const pieceWhy = (cellsP: ReadonlyArray<number>, own: ReadonlySet<number>, land: number, g: PlanarRailGraphState): string => {
    for (let k = 1; k < cellsP.length; k++) {
      const u = cellsP[k - 1]!;
      const v = cellsP[k]!;
      const he = halfEdgeOf(u, v);
      const name = settlementByCell.get(v)?.name ?? `cell ${v}`;
      if (he < 0) return 'a gap';
      if (landComp[v] !== land || heMetrics.ensure(he) !== 1) return `off dry land at ${name}`;
      if (heMetrics.steep[he] === 1) return `too steep at ${name}`;

      if (g.wouldCrossExisting(he, u, v)) return `crosses track at ${name}`;
      if (k < cellsP.length - 1) {
        if (settlementCells.has(v)) return `through ${name}`;
        if (g.nodes.has(v)) return `onto other track at ${name}`;
        if (own.has(v)) return 'over itself';
        if (g.railRingDist[v]! <= 2 && g.stationRing[v] !== 1) return `beside other track at ${name}`;
      }
    }
    return 'next to a town';
  };
  /**
   * Whether a step from station cell `st` to `nb` may leave it, `prev` being the line's own cell on
   * the station's other side (or -1). The line carries straight on from its own track there, within
   * the station turn, and runs along no other line's track; only a line that ends at the station
   * must carry on from a track already there. (Straightening a line, `g` holds every line but its
   * own: asking it to continue another line's track kept a line through a junction from running
   * straight, and drew it in an arc.)
   */
  const leavesStation = (st: number, nb: number, prev: number, g: PlanarRailGraphState): boolean => {
    const tracks = g.nodeNeighbors.get(st);
    if (tracks && tracks.has(nb)) return false;
    if (tracks) {
      const d = dirOf(st, nb);
      for (const t of tracks) if (dot(d, dirOf(st, t)) > COS_OWN_CELL) return false;
    }
    if (prev >= 0) return dot(dirOf(prev, st), dirOf(st, nb)) >= MAX_STATION_TURN_COS;
    if (tracks && tracks.size > 0) return admit(st, nb, g) !== REFUSED;
    return true;
  };
  /**
   * A line that doubles back at a station (turning more than a right angle there, by where the
   * stations stand) to call at a place on no other line runs straight past instead, where a
   * straight piece from the station before to the station after keeps every rule (owner,
   * 2026-11-19: the Elen–Tianming link ran from Aniqual down to Amana and back up to Aniquet).
   */
  const skipDetours = (path: ReadonlyArray<number>, g: PlanarRailGraphState): number[] => {
    let cur = path.slice();
    const land = landComp[cur[0]!]!;
    for (let guard = 0; guard < 16; guard++) {
      const segs = splitAtStations(cur);
      let changed = false;
      for (let i = 0; i + 1 < segs.length && !changed; i++) {
        const A = segs[i]![0]!;
        const B = segs[i]![segs[i]!.length - 1]!;
        const C = segs[i + 1]![segs[i + 1]!.length - 1]!;
        // B on another line stays served by it (owner, 2026-11-20: the Elen line dipped to Amana and
        // back again once Amana had its own leg to Pelenoron) — where that line still reaches this
        // one without it, so nothing hanging off B is cut off.
        if (dot(dirOf(A, B), dirOf(B, C)) >= 0) continue;
        if (g.nodes.has(B)) {
          const mine = new Set(cur);
          mine.delete(B);
          const seen = new Set([B]);
          const stack = [B];
          let reaches = false;
          while (stack.length && !reaches) {
            const u = stack.pop()!;
            for (const w of g.nodeNeighbors.get(u) ?? []) {
              if (mine.has(w)) reaches = true;
              if (!seen.has(w)) seen.add(w), stack.push(w);
            }
          }
          if (!reaches) continue;
        }
        const r = rasterLine(A, C, 0);
        if (!r) continue;
        const before = segs.slice(0, i).flatMap((sg, k) => (k === 0 ? sg : sg.slice(1)));
        const after = segs.slice(i + 2).flatMap((sg) => sg.slice(1));
        const own = new Set([...before, ...after]);
        own.delete(A);
        own.delete(C);
        if (!pieceOk(r, own, land, g)) continue;
        const intoA = before.length >= 2 ? before[before.length - 2]! : -1;
        const outC = after.length >= 1 ? after[0]! : -1;
        if (!leavesStation(A, r[1]!, intoA, g)) continue;
        if (!leavesStation(C, r[r.length - 2]!, outC, g)) continue;
        const next = [...(before.length ? before : [A]), ...r.slice(1), ...after];
        if (new Set(next).size !== next.length) continue;
        cur = next;
        changed = true;
      }
      if (!changed) break;
    }
    return cur;
  };
  /** Cost on the ground of open line along a piece, m of level line (Infinity where too steep to climb in the open). */
  const groundCostOf = (p: GroundProfile): number =>
    p.sustainedGrade > RAILWAY_ENGINEERING_RULES.rulingGradient
      ? Infinity
      : p.lengthMeters * elevationPenaltyOf(p.highestMeters) * stage1GradePenalty(p.sustainedGrade, RAILWAY_ENGINEERING_RULES.steepGradeOnset) +
        p.climbMeters * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
  const straightGroundCost = (a: number, b: number): number => {
    const key = a * mesh.cellCount + b;
    let cost = memo.straightCost.get(key);
    if (cost === undefined) {
      const [la, aa] = lonLatOf(a);
      const [lb, ab] = lonLatOf(b);
      cost = groundCostOf(groundProfileOfPiece(state, la, aa, lb, ab, GROUND_PROFILE_OPTS));
      memo.straightCost.set(key, cost);
    }
    return cost;
  };
  /** The same price for the way through `seg` from index i to j, step by step as the planner priced it. */
  const wayGroundCost = (seg: ReadonlyArray<number>, i: number, j: number): number => {
    let sum = 0;
    for (let k = i; k < j; k++) {
      const u = seg[k]!;
      const v = seg[k + 1]!;
      if (!isDryLandCell(state, u) || !isDryLandCell(state, v)) {
        // A bridge: its span priced as the planner prices bridges.
        sum += cellMeters(u, v) * RAILWAY_ENGINEERING_RULES.bridgeCostFactor;
        continue;
      }
      const he = halfEdgeOf(u, v);
      sum += he >= 0 ? groundCostOf(halfEdgeProfile(state, he, u, v)) : straightGroundCost(u, v);
    }
    return sum;
  };
  const pullTight = (path: ReadonlyArray<number>, g: PlanarRailGraphState): number[] => {
    const land = landComp[path[0]!]!;
    const out: number[] = [path[0]!];
    const segs = splitAtStations(path);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si]!;
      const n = seg.length - 1;
      if (n < 2) {
        out.push(...seg.slice(1));
        continue;
      }
      const own = new Set<number>([...out, ...path]);
      for (const c of seg) own.delete(c);
      const intoStart = out.length >= 2 ? out[out.length - 2]! : -1;
      // Where the line goes on from this stretch's end: the next stretch is pulled straight too, so
      // its direction is toward its far station, not along its old first cell.
      const nextAfter = si + 1 < segs.length ? segs[si + 1]![segs[si + 1]!.length - 1]! : -1;
      // Calling places near the stretch that it does not pass already: pulled tight, it may not come
      // within calling distance of one without calling there (the planner's rule; owner standard: a
      // line passing a town of 5,000 within 30 km calls).
      const reachKm = cellMeters(seg[0]!, seg[n]!) / 1000 + RULES.majorCallKm + cellKm;
      const callLimit = (x: Settlement): number =>
        x.administrativeTier === 'capital' || (x.population >= RULES.majorPopulation && (x.administrativeTier === 'provincial' || waterPortIds.has(x.id))) ? RULES.majorCallKm : RULES.callPlanKm;
      const watch = (settlementsOnLand.get(land) ?? []).filter(
        (x) => isCallingPlace(x) && !stationCellsAll.now.has(x.cellId) && dist(x, settlementByCell.get(seg[0]!)!) / 1000 < reachKm && kmToPath(x.lon, x.lat, seg) >= callLimit(x),
      );
      /** A straight piece from seg[i] to seg[j] that keeps the station rules at whichever ends are stations. */
      const fits = (r: ReadonlyArray<number>, i: number, j: number, pulledSoFar: ReadonlyArray<number>): boolean => {
        // Straightened only where it is no dearer on the ground (spec 2026-11-20): the straight line
        // between the two cells, priced on the ground, costs no more than the way it replaces.
        // Track it runs on with another line (out to a junction) stays as it is.
        for (let k = i; k < j; k++) if (g.edges.has(edgeKey(seg[k]!, seg[k + 1]!))) return false;
        if (!(straightGroundCost(seg[i]!, seg[j]!) <= wayGroundCost(seg, i, j))) return false;
        if (!pieceOk(r, new Set([...own, ...pulledSoFar]), land, g)) return false;
        if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) return false;
        if (i === 0 && !leavesStation(seg[0]!, r[1]!, intoStart, g)) return false;
        if (j === n && !leavesStation(seg[n]!, r[r.length - 2]!, si + 1 < segs.length ? segs[si + 1]![1]! : -1, g)) return false;
        if (j === n && nextAfter >= 0 && dot(dirOf(r[r.length - 2]!, seg[n]!), dirOf(seg[n]!, nextAfter)) < MAX_STATION_TURN_COS) return false;
        return true;
      };
      const pulled: number[] = [seg[0]!];
      let i = 0;
      while (i < n) {
        let found: number[] | null = null;
        let j = n;
        for (; j > i + 1; j--) {
          const r = rasterLine(seg[i]!, seg[j]!, 0);
          if (r && fits(r, i, j, pulled.slice(0, -1))) {
            found = r;
            break;
          }
        }
        if (i === 0 && j === n && found && report.notStraight) {
          const sa = settlementByCell.get(seg[0]!)!.id;
          const sb = settlementByCell.get(seg[n]!)!.id;
          delete report.notStraight[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`];
        }
        if (i === 0 && j !== n) {
          // Not straight end to end: the rule that held the straight line back, for the report.
          const r = rasterLine(seg[0]!, seg[n]!, 0);
          const own0 = new Set([...own]);
          let why = '';
          if (!r) why = 'no straight run of cells';
          else if (seg.some((c, k) => k < n && g.edges.has(edgeKey(c, seg[k + 1]!)))) why = 'runs on another line\'s track';
          else if (!(straightGroundCost(seg[0]!, seg[n]!) <= wayGroundCost(seg, 0, n))) why = 'dearer on the ground';
          else if (!pieceOk(r, own0, land, g)) why = pieceWhy(r, own0, land, g);
          else if (watch.some((x) => kmToPath(x.lon, x.lat, r) < callLimit(x))) why = 'would pass a town without calling';
          else if (!leavesStation(seg[0]!, r[1]!, intoStart, g) || !leavesStation(seg[n]!, r[r.length - 2]!, si + 1 < segs.length ? segs[si + 1]![1]! : -1, g)) why = "leaves a station off its axis";
          else why = 'turns too far into the next stretch';
          const sa = settlementByCell.get(seg[0]!)!.id;
          const sb = settlementByCell.get(seg[n]!)!.id;
          (report.notStraight ??= {})[`${Math.min(sa, sb)}:${Math.max(sa, sb)}`] = why;
        }
        if (!found) {
          pulled.push(seg[i + 1]!);
          i++;
          continue;
        }
        pulled.push(...found.slice(1));
        i = j;
      }
      out.push(...(new Set(pulled).size === pulled.length ? pulled.slice(1) : seg.slice(1)));
    }
    return new Set(out).size === out.length ? out : path.slice();
  };
  /**
   * A line meets a station along its axis: real through stations turn 0–10°, 20–30° at most, and
   * the line spends its change of direction on the open line (reports/Rail curvature and station
   * alignment.md). Where a stretch's first cell lies more than SQUARE_DEG off the axis of a station
   * other lines already use, the drawn line must hook round to come in straight (owner, 2026-11-22:
   * Pakanaskia–Okintelle, "a more sweeping motion"); the stretch is routed again so that it
   * leaves within SQUARE_DEG of the axis (on track already there out to a junction where the axis
   * cells are taken), where that costs at most SQUARE_COST_SHARE times as much on the ground.
   */
  const SQUARE_DEG = 30;
  const SQUARE_COST_SHARE = 1.25;
  /**
   * Running on along another line's track to its end is overlap the map shows (owner, 2026-11-22: "less
   * overlap"): priced as new line, so a line running on joins the track near its end, not early.
   */
  const RUN_ON_SHARED_SHARE = 0.6;
  const sqG = new Float64Array(mesh.cellNeighborIds.length);
  const sqPrev = new Int32Array(mesh.cellNeighborIds.length);
  const sqStamp = new Uint32Array(mesh.cellNeighborIds.length);
  /**
   * The drawn river each cell holds (-1: none). A river is drawn through the cells it drains, so a line
   * laid along those cells weaves over it, crossing twice where once would do (owner, 2026-11-22:
   * Pakanaskia–Okintelle, Abilley–Natchillicoo–Chee). A line takes a river's cell only to cross it.
   */
  const riverOfCell = new Int32Array(mesh.cellCount).fill(-1);
  for (const rv of state.rivers) {
    const c = rv.coordinates;
    let hint = 0;
    for (let k = 0; k + 1 < c.length; k += 2) {
      hint = findNearestCell(mesh, c[k]!, c[k + 1]!, hint);
      riverOfCell[hint] = rv.id;
    }
  }
  /** What a step into a river's cell costs on top of the ground: a bridge, m. */
  const RIVER_CELL_COST_M = 5_000;
  /** River cells of `p` between its ends, as their cost. */
  const riverCost = (p: ReadonlyArray<number>, i: number, j: number): number => {
    let m = 0;
    for (let k = Math.max(1, i + 1); k < Math.min(p.length - 1, j); k++) if (riverOfCell[p[k]!]! >= 0) m += RIVER_CELL_COST_M;
    return m;
  };
  /** Whether `seg` runs along a river: two or more of its inner cells are the same river's. */
  const hugsRiver = (seg: ReadonlyArray<number>): boolean => {
    const seen = new Map<number, number>();
    for (let k = 1; k + 1 < seg.length; k++) {
      const r = riverOfCell[seg[k]!]!;
      if (r < 0) continue;
      const n = (seen.get(r) ?? 0) + 1;
      if (n >= 2) return true;
      seen.set(r, n);
    }
    return false;
  };
  const sqGen = { now: 0 };
  return {
    RIVER_CELL_COST_M, RUN_ON_SHARED_SHARE, SQUARE_COST_SHARE, SQUARE_DEG, groundCostOf, hugsRiver, leavesStation, pieceOk, pieceWhy,
    pullTight, riverCost, riverOfCell, skipDetours, sqG, sqGen, sqPrev, sqStamp, straightGroundCost, wayGroundCost,
  };
}

export type PlanStraighten = ReturnType<typeof planStraighten>;
