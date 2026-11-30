import { detCos } from '../det-math.js';
import { edgeKey, isDryLandCell, unitVec } from './dry-land.js';
import type { PlanarRailGraphState } from './graph.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanCorridor } from './plan-corridor.js';
import type { PlanDefects } from './plan-defects.js';
import type { PlanEconomy } from './plan-economy.js';
import { mixBits, mixFloat } from './plan-memo.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { RailLineKind } from './report.js';
import { COS_MAX_RUNNING, COS_MAX_STATION, DEG_TO_RAD } from './rules.js';
import { REFUSED } from './search-types.js';
import type { Settlement } from '@fantasy-maps/core';

export interface LegQuery {
  from: number;
  /** Heading the leg must carry on from at `from` (unit, mercator), or null. */
  inDir: [number, number] | null;
  /** Goal cells and an extra cost for ending there. */
  goals: ReadonlyMap<number, number>;
  /** Where the line goes after the goal (to keep the arrival heading useful), or -1. */
  after: number;
  band: Uint8Array | null;
  forbid: Uint8Array | null;
  land: number;
  maxStates?: number;
}
/** What a leg search is asked and what it is signed with, so the same question on unchanged ground is answered from memory. */
export function planLegs(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, defectsPart: PlanDefects,
  economyPart: PlanEconomy, callsPart: PlanCalls, corridorPart: PlanCorridor,
) {
  const { barred, memo, state } = args;
  const { mesh, report } = reportPart;
  const { capitals, heMetrics, landComp, nodeNx, nodeNy, railGraph, settlementByCell, settlementCells } = worldPart;
  const { cellMeters } = pathsPart;
  const { commit } = defectsPart;
  const { economy, pathMeters } = economyPart;
  const { hasPaved, pavedOnLand } = callsPart;
  const { kmOnLand, planned } = corridorPart;
  const layPlanned = (path: number[], kind: RailLineKind): void => {
    const land = landComp[path[0]!]!;
    // Only new track counts against the landmass's rail: a line running on track already laid adds none.
    let newMeters = 0;
    for (let i = 0; i + 1 < path.length; i++) if (!railGraph.now.edges.has(edgeKey(path[i]!, path[i + 1]!))) newMeters += cellMeters(path[i]!, path[i + 1]!);
    kmOnLand.set(land, (kmOnLand.get(land) ?? 0) + newMeters / 1000);
    planned.push({ kind, path });
    report.planned.push({ kind, stationIds: path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id), km: pathMeters(path) / 1000 });
    commit(path);
  };
  const lands = [...pavedOnLand.keys()].filter((l) => l >= 0 && pavedOnLand.get(l)! > 0).sort((x, y) => x - y);
  // Head-on termini the world may have: one capital in six (of those with paved road), rounded up.
  const headOnLeft = { now: Math.ceil(capitals.filter((c) => hasPaved(c.polityId, landComp[c.cellId]!)).length / 6) };
  // Distances of the plain search, reused for every landmass.
  const plainDist = new Float64Array(mesh.cellCount);
  const plainSrc = new Int32Array(mesh.cellCount);
  const plainPrev = new Int32Array(mesh.cellCount);
  const tonnesBetween = (a: Settlement, b: Settlement): number => {
    let t = 0;
    for (const i of economy.pairsOf.get(a.id) ?? []) {
      const p = economy.pairs[i]!;
      if (p.a === b.id || p.b === b.id) t += p.tonnes;
    }
    return t;
  };
  // ---- Rail round 6 planner (clean room). The mature network is planned as lines: trunks are
  // chains of the major places along corridors (capitals mid-chain wherever the ground lets a line
  // run straight through), each searched leg by leg as one alignment with a turn limit, calling at
  // every place it passes; then joins between pieces holding bordering capitals; then branches by
  // traffic per unit of cost. The plan is cut into an ordered build list; `railMaturity` takes the
  // first part of that list that fits the landmass's share of its paved road.
  const MAX_TURN_COS = COS_MAX_RUNNING;
  const MAX_STATION_TURN_COS = COS_MAX_STATION;
  const TURN_COST_PER_RAD2 = 0.9;
  /** Most cells a leg runs on a track already laid before leaving it at a junction (or after joining it). */
  const JUNCTION_MAX_SHARED_CELLS = 3;
  /** Price of a metre of track run on out to a junction, in metres of new line. */
  const JUNCTION_SHARED_COST_SHARE = 1 / 3;
  const PARALLEL_COST = 2.5;
  const legScratchG = new Float64Array(mesh.cellNeighborIds.length);
  const legScratchPrev = new Int32Array(mesh.cellNeighborIds.length);
  const legScratchStamp = new Uint32Array(mesh.cellNeighborIds.length);
  const legGen = { now: 0 };
  const legStats = { now: '' };
  const dirOf = (a: number, b: number): [number, number] => unitVec(nodeNx[b]! - nodeNx[a]!, nodeNy[b]! - nodeNy[a]!);
  // dirOf along each half-edge, kept (NaN: not yet worked out).
  const heDirX = new Float64Array(mesh.cellNeighborIds.length).fill(NaN);
  const heDirY = new Float64Array(mesh.cellNeighborIds.length);
  const fillHeDir = (he: number, u: number, v: number): void => {
    const d = dirOf(u, v);
    heDirX[he] = d[0];
    heDirY[he] = d[1];
  };
  if (!memo.turnBase) {
    const total = mesh.cellNeighborIds.length;
    const base = new Uint32Array(total + 1);
    for (let he = 0; he < total; he++) {
      const v = mesh.cellNeighborIds[he]!;
      base[he + 1] = base[he]! + (mesh.cellNeighborOffsets[v + 1]! - mesh.cellNeighborOffsets[v]!);
    }
    memo.turnBase = base;
    memo.turnOf = new Float64Array(base[total]!).fill(NaN);
  }
  const turnBase = memo.turnBase;
  const turnOf = memo.turnOf!;
  // Whether each cell holds a settlement, and whether it is dry land (read at every step of a search).
  const settlementCellFlag = new Uint8Array(mesh.cellCount);
  for (const c of settlementCells) settlementCellFlag[c] = 1;
  const dryFlag = new Uint8Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) dryFlag[c] = isDryLandCell(state, c) ? 1 : 0;
  // The search's estimate of what is left from each cell, kept for the search under way.
  const heurOf = new Float64Array(mesh.cellCount);
  const heurStamp = new Uint32Array(mesh.cellCount);
  const dot = (p: readonly [number, number], q: readonly [number, number]): number => p[0] * q[0] + p[1] * q[1];
  // A new track at a station must take a cell of its own and carry straight on from a track at the
  // other end of the station (a tangent junction: it may leave beside a track it then parts from).
  const COS_OWN_CELL = detCos(22 * DEG_TO_RAD);
  const admit = (station: number, nb: number, g: PlanarRailGraphState = railGraph.now): number => {
    const existing = g.nodeNeighbors.get(station);
    if (!existing || existing.size === 0) return 1;
    if (existing.has(nb)) return REFUSED;
    const d = dirOf(station, nb);
    if (g.headOn.has(station)) {
      if (existing.size >= 2) return REFUSED;
      for (const t of existing) if (dot(d, dirOf(station, t)) > COS_OWN_CELL) return REFUSED;
      return 1;
    }
    const side = g.sideOf(station, nb);
    let best = REFUSED;
    for (const t of existing) {
      const cos = dot(d, dirOf(station, t));
      if (cos > COS_OWN_CELL) return REFUSED;
      if (side !== 0 && g.sideOf(station, t) === side) continue;
      if (-cos >= railGraph.now.startCos && -cos > best) best = -cos;
    }
    return best;
  };
  /** Whether a leg may run on track out to a junction in open country (off while lines already laid are reshaped). */
  const junctionsAllowed = { now: true };
  /** While the last try at joining bordering capitals runs: a line may pass a village it cannot call at (see routeLine). */
  const villagesPassedAsLastResort = { now: false };
  /** Villages the last try passes without calling from the start (see routeLine). */
  const villagesToPass = new Set<number>();
  /** Cheapest leg within the rules: no fork off track, no crossing, a turn limit, the ruling gradient. */
  const legTouchStamp = new Uint32Array(mesh.cellCount);
  const legTouched: { now: number[] } = { now: [] };
  /** Notes that the search under way reads the track, the barred steps or its band at cell `c`. */
  const touch = (c: number): void => {
    if (legTouchStamp[c] !== legGen.now) {
      legTouchStamp[c] = legGen.now;
      legTouched.now.push(c);
    }
  };
  // Barred steps, summed per cell they leave.
  const barredSig = new Int32Array(mesh.cellCount);
  for (const he of barred) barredSig[heMetrics.origin[he]!] = (barredSig[heMetrics.origin[he]!]! + mixBits(he, 0x3c6ef372)) | 0;
  const legSigA = { now: 0 };
  const legSigB = { now: 0 };
  /** Sums up, into legSigA/legSigB, all a search over `cellsRead` and `bucketsRead` reads of the track as it lies now. */
  const signLeg = (q: LegQuery, cellsRead: ArrayLike<number>, bucketsRead: ArrayLike<number>): void => {
    let a = 0;
    let b = 0;
    const g = railGraph.now;
    const { band, forbid } = q;
    for (let i = 0; i < cellsRead.length; i++) {
      const c = cellsRead[i]!;
      const ring = g.railRingDist[c]!;
      let v = ring | (g.stationRing[c]! << 8) | ((band === null ? 2 : band[c] === 1 ? 1 : 0) << 9) | ((forbid === null ? 2 : forbid[c] === 1 ? 1 : 0) << 11);
      const bs = barredSig[c]!;
      if (bs !== 0) v = mixBits(v, bs);
      if (ring === 0) {
        // A cell of track: its tracks, and its station's layout.
        let acc = 0;
        const nbs = g.nodeNeighbors.get(c);
        if (nbs) for (const t of nbs) acc = (acc + mixBits(t, 0x2545f491)) | 0;
        v = mixBits(v, acc);
        const axis = g.stationAxis.get(c);
        if (axis) v = mixFloat(mixFloat(v, axis[0]), axis[1]);
        if (g.headOn.has(c)) v = mixBits(v, 0x68bc21eb);
      }
      a = (a + mixBits(c, v)) | 0;
      b ^= mixBits(v ^ 0x5bd1e995, c);
    }
    for (let i = 0; i < bucketsRead.length; i++) {
      const k = bucketsRead[i]!;
      const sig = g.bucketSig[k]!;
      a = (a + mixBits(k ^ 0x40000000, sig)) | 0;
      b ^= mixBits(sig, k + 0x1b873593);
    }
    legSigA.now = a;
    legSigB.now = b;
  };
  return {
    COS_OWN_CELL, JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, MAX_STATION_TURN_COS, MAX_TURN_COS, PARALLEL_COST,
    TURN_COST_PER_RAD2, admit, dirOf, dot, dryFlag, fillHeDir, heDirX, heDirY, headOnLeft, heurOf, heurStamp, junctionsAllowed, lands,
    layPlanned, legGen, legScratchG, legScratchPrev, legScratchStamp, legSigA, legSigB, legStats, legTouchStamp, legTouched,
    settlementCellFlag, signLeg, touch, turnBase, turnOf, villagesPassedAsLastResort, villagesToPass,
  };
}

export type PlanLegs = ReturnType<typeof planLegs>;
