import { detAcos, detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { edgeKey } from './dry-land.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { LegQuery, PlanLegs } from './plan-legs.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { COS_MAX_STATION, DEG_TO_RAD, RAILWAY_ENGINEERING_RULES } from './rules.js';
import { REFUSED } from './search-types.js';

/** One leg searched anew: its start and goal sectors, the track it may share, and the searches tried in turn. */
export function planLegSearch(
  reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, callsPart: PlanCalls, corridorPart: PlanCorridor,
  legsPart: PlanLegs,
) {
  const { cells, mesh } = reportPart;
  const { heMetrics, landComp, railGraph, settlementCells } = worldPart;
  const { cellMeters } = pathsPart;
  const { KM_PER_DEG } = callsPart;
  const { bridgeSpan, plainStepCost } = corridorPart;
  const {
    JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, MAX_TURN_COS, PARALLEL_COST, TURN_COST_PER_RAD2, admit,
    dirOf, dot, dryFlag, fillHeDir, heDirX, heDirY, heurOf, heurStamp, junctionsAllowed, legGen, legScratchG, legScratchPrev,
    legScratchStamp, legStats, legTouchStamp, settlementCellFlag, touch, turnBase, turnOf,
  } = legsPart;
  const searchLegAnew = (q: LegQuery): number[] | null => {
    const startTracks = railGraph.now.nodeNeighbors.get(q.from);
    legGen.now++;
    if (legGen.now === 0xffffffff) {
      legScratchStamp.fill(0);
      legTouchStamp.fill(0);
      heurStamp.fill(0);
      legGen.now = 1;
    }
    touch(q.from);
    for (const goal of q.goals.keys()) touch(goal);
    const heap = new MinHeap();
    let legStarts = 0;
    let legClosest = Infinity;
    let arrivalsRefused = 0;
    const goalCells = [...q.goals.keys()];
    const cosLat = detCos(mesh.cellLat[q.from]! * DEG_TO_RAD);
    const heurGen = legGen.now;
    const heur = (c: number): number => {
      if (heurStamp[c] === heurGen) return heurOf[c]!;
      let best = Infinity;
      for (let i = 0; i < goalCells.length; i++) {
        const g = goalCells[i]!;
        const dx = (mesh.cellLon[c]! - mesh.cellLon[g]!) * cosLat;
        const dy = mesh.cellLat[c]! - mesh.cellLat[g]!;
        const d = dx * dx + dy * dy;
        if (d < best) best = d;
      }
      heurStamp[c] = heurGen;
      return (heurOf[c] = Math.sqrt(best) * KM_PER_DEG * 1000 * 0.75);
    };
    // Near the leg's own ends a line may run beside the track it leaves or joins (the throat).
    const endZone = new Set<number>();
    for (const c0 of [q.from, ...goalCells]) {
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
    const cellOk = (w: number): boolean =>
      landComp[w] === q.land && (q.band === null || q.band[w] === 1) && (q.forbid === null || q.forbid[w] !== 1 || q.goals.has(w));
    const e0 = mesh.cellNeighborOffsets[q.from + 1]!;
    for (let he = mesh.cellNeighborOffsets[q.from]!; he < e0; he++) {
      const w = mesh.cellNeighborIds[he]!;
      touch(w);
      if (!cellOk(w)) continue;
      if (railGraph.now.nodes.has(w) && !q.goals.has(w)) continue;
      if (railGraph.now.edges.has(edgeKey(q.from, w))) continue;
      const c0 = plainStepCost(he, w);
      if (!Number.isFinite(c0) || railGraph.now.wouldCrossExisting(he, q.from, w)) continue;
      const d = dirOf(q.from, w);
      if (q.inDir && dot(q.inDir, d) < MAX_STATION_TURN_COS) continue;
      let startExtra = 0;
      if (startTracks && startTracks.size > 0) {
        const a = admit(q.from, w);
        if (a === REFUSED) continue;
        // Past the station limit, only where nothing straighter fits; the drawn line still leaves
        // along the station's axis and parts from the other track after one handle length.
        if (a < COS_MAX_STATION) startExtra = 30_000;
      }
      legScratchStamp[he] = legGen.now;
      legStarts++;
      legScratchG[he] = c0 + startExtra;
      legScratchPrev[he] = -1;
      heap.push(he, c0 + heur(w));
    }
    // Junctions in open country (owner, 2026-11-21: "tracks only meeting at stations is strictly
    // wrong"): a leg may run out of its station on a track already there for a few cells and leave it
    // at a junction, priced as shared track up to there; and may likewise join a track a few cells
    // short of its goal and run in on it. A junction is a plain cell of track (no station, no other
    // junction), and the branch turns off the track no more than a train runs through a station.
    const seedPrefix = new Map<number, number[]>();
    const junctionGoal = new Map<number, { suffix: number[]; extra: number }>();
    const withJunctions = junctionsAllowed.now;
    // Running out on another line's track to a junction saves building it but every journey still
    // runs the distance: a third of the price of new line, so a branch shares track where that saves
    // real building, not where it is a detour.
    const sharedPrice = (m: number): number => m * JUNCTION_SHARED_COST_SHARE;
    /** The cells along the track from `station` through its neighbour `t`, up to the first station or junction. */
    const trackOut = (station: number, t: number): number[] => {
      const out: number[] = [];
      let prev = station;
      let cur = t;
      for (let k = 0; k < JUNCTION_MAX_SHARED_CELLS; k++) {
        touch(cur);
        if (settlementCells.has(cur) || landComp[cur] !== q.land) break;
        const nbs = railGraph.now.nodeNeighbors.get(cur);
        if (!nbs || nbs.size !== 2) break;
        out.push(cur);
        const nx = [...nbs].find((x) => x !== prev);
        if (nx === undefined) break;
        prev = cur;
        cur = nx;
      }
      return out;
    };
    /**
     * A line may leave `station` on the track to `t` only where a train can run through the station
     * onto it as onto new track there (`admit`): straight on from a track at the other end.
     */
    const throughOnto = (station: number, t: number): boolean => {
      const side = railGraph.now.sideOf(station, t);
      for (const o of railGraph.now.nodeNeighbors.get(station) ?? []) {
        if (o === t || (side !== 0 && railGraph.now.sideOf(station, o) === side)) continue;
        if (-dot(dirOf(station, o), dirOf(station, t)) >= railGraph.now.startCos) return true;
      }
      return false;
    };
    for (const t of withJunctions ? [...(startTracks ?? [])].sort((a, b) => a - b) : []) {
      if (q.inDir && dot(q.inDir, dirOf(q.from, t)) < MAX_STATION_TURN_COS) continue;
      if (!q.inDir && !throughOnto(q.from, t)) continue;
      const along = trackOut(q.from, t);
      let sharedM = 0;
      let prev = q.from;
      for (let k = 0; k < along.length; k++) {
        const j = along[k]!;
        sharedM += cellMeters(prev, j);
        const trackDir = dirOf(prev, j);
        prev = j;
        for (let he = mesh.cellNeighborOffsets[j]!; he < mesh.cellNeighborOffsets[j + 1]!; he++) {
          const w = mesh.cellNeighborIds[he]!;
          touch(w);
          if (!cellOk(w) || (railGraph.now.nodes.has(w) && !q.goals.has(w))) continue;
          const cos = dot(trackDir, dirOf(j, w));
          if (cos < MAX_STATION_TURN_COS) continue;
          const c0 = plainStepCost(he, w);
          if (!Number.isFinite(c0) || railGraph.now.wouldCrossExisting(he, j, w)) continue;
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          const g0 = sharedPrice(sharedM) + c0 + turn * turn * TURN_COST_PER_RAD2 * heMetrics.distMeters[he]!;
          if (legScratchStamp[he] === legGen.now && legScratchG[he]! <= g0) continue;
          legScratchStamp[he] = legGen.now;
          legScratchG[he] = g0;
          legScratchPrev[he] = -1;
          seedPrefix.set(he, [q.from, ...along.slice(0, k + 1)]);
          legStarts++;
          heap.push(he, g0 + heur(w));
          // The branch may run beside the track it has just left.
          for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        }
      }
    }
    for (const [goal, goalExtra] of withJunctions ? q.goals : new Map<number, number>()) {
      for (const t of [...(railGraph.now.nodeNeighbors.get(goal) ?? [])].sort((a, b) => a - b)) {
        if (!throughOnto(goal, t)) continue;
        const along = trackOut(goal, t);
        let sharedM = 0;
        let prev = goal;
        for (let k = 0; k < along.length; k++) {
          const j = along[k]!;
          sharedM += cellMeters(prev, j);
          prev = j;
          const suffix = [...along.slice(0, k).reverse(), goal];
          const extra = goalExtra + sharedPrice(sharedM);
          const had = junctionGoal.get(j);
          if (!had || had.extra > extra) junctionGoal.set(j, { suffix, extra });
          for (let n = mesh.cellNeighborOffsets[j]!; n < mesh.cellNeighborOffsets[j + 1]!; n++) endZone.add(mesh.cellNeighborIds[n]!);
        }
      }
    }
    const maxStates = q.maxStates ?? 120_000;
    let settled = 0;
    let bestEnd = -1;
    let bestEndCost = Infinity;
    let bestSuffix: number[] | null = null;
    while (heap.size > 0) {
      const topKey = heap.peekKey();
      const he = heap.popId();
      const g = legScratchG[he]!;
      if (topKey - heur(mesh.cellNeighborIds[he]!) > g + 1e-6) continue;
      if (g >= bestEndCost) break;
      if (++settled > maxStates) break;
      const u = heMetrics.origin[he]!;
      const v = mesh.cellNeighborIds[he]!;
      {
        const hv = heur(v);
        if (hv < legClosest) legClosest = hv;
      }
      if (q.goals.has(v)) {
        // Arrival: it must fit the tracks already at the goal, and is charged for a heading that
        // does not suit where the line goes next.
        const tracks = railGraph.now.nodeNeighbors.get(v);
        let ok = !tracks || tracks.size === 0 ? 1 : admit(v, u);
        // An arrival that leaves the line facing more than a right angle from its next call can
        // never carry on there (the next leg leaves within the station turn): it is no arrival.
        if (ok !== REFUSED && q.after >= 0 && q.after !== v && dot(dirOf(u, v), dirOf(v, q.after)) < 0) ok = REFUSED;
        if (ok === REFUSED) arrivalsRefused++;
        if (ok !== REFUSED) {
          let extra = q.goals.get(v)! + (ok < COS_MAX_STATION ? 30_000 : 0);
          if (q.after >= 0 && q.after !== v) {
            const turn = detAcos(Math.max(-1, Math.min(1, dot(dirOf(u, v), dirOf(v, q.after)))));
            extra += turn * turn * 20_000;
          }
          if (g + extra < bestEndCost) {
            bestEndCost = g + extra;
            bestEnd = he;
            bestSuffix = null;
          }
        }
        continue;
      }
      const jGoal = junctionGoal.get(v);
      if (jGoal && !q.goals.has(v)) {
        // Arrival at a junction: the branch joins the track facing on along it to the goal.
        const onward = dirOf(v, jGoal.suffix[0]!);
        const cos = dot(dirOf(u, v), onward);
        const lastFrom = jGoal.suffix.length >= 2 ? jGoal.suffix[jGoal.suffix.length - 2]! : v;
        const goal = jGoal.suffix[jGoal.suffix.length - 1]!;
        let ok = cos >= MAX_STATION_TURN_COS;
        if (ok && q.after >= 0 && q.after !== goal && dot(dirOf(lastFrom, goal), dirOf(goal, q.after)) < 0) ok = false;
        if (!ok) arrivalsRefused++;
        else {
          const turn = detAcos(Math.max(-1, Math.min(1, cos)));
          let extra = jGoal.extra + turn * turn * TURN_COST_PER_RAD2 * cellMeters(u, v);
          if (q.after >= 0 && q.after !== goal) {
            const t2 = detAcos(Math.max(-1, Math.min(1, dot(dirOf(lastFrom, goal), dirOf(goal, q.after)))));
            extra += t2 * t2 * 20_000;
          }
          if (g + extra < bestEndCost) {
            bestEndCost = g + extra;
            bestEnd = he;
            bestSuffix = jGoal.suffix;
          }
        }
        continue;
      }
      if (railGraph.now.railRingDist[v] === 0) continue;
      if (heDirX[he] !== heDirX[he]) fillHeDir(he, u, v);
      const inX = heDirX[he]!;
      const inY = heDirY[he]!;
      const atSettlement = settlementCellFlag[v] === 1;
      const limit = atSettlement ? MAX_STATION_TURN_COS : MAX_TURN_COS;
      const s0 = mesh.cellNeighborOffsets[v]!;
      const e = mesh.cellNeighborOffsets[v + 1]!;
      const turnAt = turnBase[he]! - s0;
      for (let he2 = s0; he2 < e; he2++) {
        const w = mesh.cellNeighborIds[he2]!;
        touch(w);
        if (w !== u && dryFlag[w] !== 1 && !atSettlement) {
          // A bridge: from v over the water cell w to land x beyond, the span straight.
          const ew = mesh.cellNeighborOffsets[w + 1]!;
          for (let hwx = mesh.cellNeighborOffsets[w]!; hwx < ew; hwx++) {
            const x = mesh.cellNeighborIds[hwx]!;
            touch(x);
            if (x === v || x === u || !cellOk(x) || dryFlag[x] !== 1) continue;
            if (railGraph.now.nodes.has(x) && !q.goals.has(x) && !junctionGoal.has(x)) continue;
            const outD = dirOf(v, x);
            const cosB = inX * outD[0] + inY * outD[1];
            if (cosB < limit) continue;
            const span = bridgeSpan(v, x);
            if (!span) continue;
            if (railGraph.now.wouldCrossExisting(he2, v, w) || railGraph.now.wouldCrossExisting(hwx, w, x)) continue;
            const turn = detAcos(Math.max(-1, Math.min(1, cosB)));
            const ng =
              g +
              span.meters * RAILWAY_ENGINEERING_RULES.bridgeCostFactor +
              Math.abs(cells.elevationMeters[x]! - cells.elevationMeters[v]!) * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter +
              turn * turn * TURN_COST_PER_RAD2 * span.meters;
            if (legScratchStamp[hwx] === legGen.now && legScratchG[hwx]! <= ng) continue;
            // The step onto the water is a waypoint of the path, never a state of its own.
            if (legScratchStamp[he2] !== legGen.now || legScratchG[he2]! > g) {
              legScratchStamp[he2] = legGen.now;
              legScratchG[he2] = g;
              legScratchPrev[he2] = he;
            }
            legScratchStamp[hwx] = legGen.now;
            legScratchG[hwx] = ng;
            legScratchPrev[hwx] = he2;
            heap.push(hwx, ng + heur(x));
          }
          continue;
        }
        if (w === u || !cellOk(w)) continue;
        if (railGraph.now.railRingDist[w] === 0 && !q.goals.has(w) && !junctionGoal.has(w)) continue;
        // No running beside other track away from stations.
        if (railGraph.now.railRingDist[w] === 1 && railGraph.now.stationRing[w] !== 1 && !endZone.has(w)) continue;
        if (heDirX[he2] !== heDirX[he2]) fillHeDir(he2, v, w);
        const cos = inX * heDirX[he2]! + inY * heDirY[he2]!;
        if (cos < limit) continue;
        let c = plainStepCost(he2, w);
        if (!Number.isFinite(c) || railGraph.now.wouldCrossExisting(he2, v, w)) continue;
        let turn = turnOf[turnAt + he2]!;
        if (turn !== turn) turn = turnOf[turnAt + he2] = detAcos(Math.max(-1, Math.min(1, cos)));
        c += turn * turn * TURN_COST_PER_RAD2 * heMetrics.distMeters[he2]!;
        if (railGraph.now.railRingDist[w]! <= 2 && railGraph.now.stationRing[w] !== 1 && !q.goals.has(w)) c *= PARALLEL_COST;
        const ng = g + c;
        if (legScratchStamp[he2] === legGen.now && legScratchG[he2]! <= ng) continue;
        legScratchStamp[he2] = legGen.now;
        legScratchG[he2] = ng;
        legScratchPrev[he2] = he;
        heap.push(he2, ng + heur(w));
      }
    }
    legStats.now = `settled ${settled}${settled > maxStates ? ' (cap)' : ''}, starts ${legStarts}, arrivals refused ${arrivalsRefused}, closest ${Math.round(legClosest / 750)} km`;
    if (bestEnd < 0) return null;
    const out: number[] = [];
    let first = bestEnd;
    for (let he = bestEnd; he >= 0; he = legScratchPrev[he]!) {
      out.push(mesh.cellNeighborIds[he]!);
      first = he;
    }
    const prefix = seedPrefix.get(first);
    if (prefix) for (let k = prefix.length - 1; k >= 0; k--) out.push(prefix[k]!);
    else out.push(q.from);
    out.reverse();
    if (bestSuffix) out.push(...bestSuffix);
    // A leg visits no cell twice.
    if (new Set(out).size !== out.length) return null;
    return out;
  };
  return { searchLegAnew };
}

export type PlanLegSearch = ReturnType<typeof planLegSearch>;
