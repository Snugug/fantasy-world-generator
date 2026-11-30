import { stage1GradePenalty } from '../rail-economics.js';
import { findNearestCell } from '../voronoi-geom.js';
import { isDryLandCell, } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanDefects } from './plan-defects.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { RailLineKind } from './report.js';
import { RAILWAY_ENGINEERING_RULES, } from './rules.js';
import { gradeForbids, } from './search-types.js';
import type { Settlement } from '@fantasy-maps/core';

export interface PlannedLine {
  kind: RailLineKind;
  path: number[];
}
/** A line sketched through the places it should call at, and whether it keeps neighbours near and closes no small ring. */
export function planCorridor(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths, defectsPart: PlanDefects,
  economyPart: PlanEconomy, callsPart: PlanCalls,
) {
  const { state } = args;
  const { cells, mesh } = reportPart;
  const { dist, heMetrics, settlementByCell, settlementById,
    settlementCells, stations, tunnelRules,
  } = worldPart;
  const { cellMeters, } = pathsPart;
  const { railLinks, railMetersOver } = economyPart;
  const { settlementsOnLand } = callsPart;
  /** Cost of a step in the plain search the trunk graph is made from: the search's own cost, straight on, on new track. */
  /**
   * A bridge between land cells `a` and `b` (either side of a water cell): the straight span's
   * length and the water under it, sampled every 250 m; null when the water is over
   * bridgeMaxWaterKm or the span is steeper than the ruling gradient.
   */
  const bridgeSpans = new Map<string, { meters: number; waterMeters: number } | null>();
  const bridgeSpan = (a: number, b: number): { meters: number; waterMeters: number } | null => {
    const key = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (bridgeSpans.has(key)) return bridgeSpans.get(key)!;
    const meters = cellMeters(a, b);
    let water = 0;
    const n = Math.max(2, Math.ceil(meters / 250));
    let at = a;
    for (let i = 1; i < n; i++) {
      const t = i / n;
      at = findNearestCell(mesh, mesh.cellLon[a]! + (mesh.cellLon[b]! - mesh.cellLon[a]!) * t, mesh.cellLat[a]! + (mesh.cellLat[b]! - mesh.cellLat[a]!) * t, at);
      if (!isDryLandCell(state, at)) water += meters / n;
    }
    const grade = Math.abs(cells.elevationMeters[b]! - cells.elevationMeters[a]!) / Math.max(1, meters);
    const out = water <= RAILWAY_ENGINEERING_RULES.bridgeMaxWaterKm * 1000 && grade <= RAILWAY_ENGINEERING_RULES.rulingGradient ? { meters, waterMeters: water } : null;
    bridgeSpans.set(key, out);
    return out;
  };
  // A step's plain cost is the same each time it is asked for in one plan: kept by half-edge (NaN: not yet worked out).
  const plainStepCosts = new Float64Array(mesh.cellNeighborIds.length).fill(NaN);
  const plainStepCost = (he: number, v: number): number => {
    const had = plainStepCosts[he]!;
    if (had === had) return had;
    return (plainStepCosts[he] = plainStepCostOf(he, v));
  };
  const plainStepCostOf = (he: number, v: number): number => {
    if (heMetrics.ensure(he) !== 1) return Infinity;
    if (gradeForbids(heMetrics, tunnelRules.now, he, -1, 0)) return Infinity;
    const tunnelled = heMetrics.steep[he] === 1 && tunnelRules.now !== undefined;
    const slope = tunnelled ? tunnelRules.now!.grade : heMetrics.rawSlope[he]!;
    const gradePenalty = stage1GradePenalty(slope, RAILWAY_ENGINEERING_RULES.steepGradeOnset);
    const d = heMetrics.distMeters[he]!;
    const under = tunnelled ? tunnelRules.now!.meters[he]! : 0;
    const climb = (tunnelled ? tunnelRules.now!.grade * d : heMetrics.climbMeters[he]!) * RAILWAY_ENGINEERING_RULES.climbCostMetersPerMeter;
    const snap = settlementCells.has(v) ? 0.52 : 1;
    return ((d - under) * heMetrics.staticMultiplier[he]! * gradePenalty + under * (tunnelled ? tunnelRules.now!.costPerMeter[he]! : 0) + climb) * snap;
  };
  /** Rail km between every two stations of the network as planned so far that are joined, from `from`. */
  const stationsNear = (s: Settlement, km: number, pool: Iterable<number>): Settlement[] => {
    const out: Settlement[] = [];
    for (const id of pool) {
      const o = settlementById.get(id)!;
      if (o.id !== s.id && dist(o, s) < km * 1000) out.push(o);
    }
    return out;
  };
  const neighboursWhy = { now: '' };
  /** The end a refused line would stop short at, and the station it points at (set with neighboursWhy). */
  const stopsShort: { now: { at: number; to: Settlement } | null } = { now: null };
  /** The two stations a refused line leaves too far apart by rail (set with neighboursWhy). */
  const farApart: { now: [number, number] | null } = { now: null };
  /** While a refused line is run on to the station it pointed at (see the major places). */
  const runningOn = { now: false };
  /** Shortest ring, metres of track, that laying `path` would close (Infinity when it closes none). */
  const ringClosedBy = (path: ReadonlyArray<number>): number => {
    const stops = path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const onNet = stops.filter((id) => stations.has(id));
    if (onNet.length < 2) return Infinity;
    const links = railLinks();
    let best = Infinity;
    // Track along the path between two of its stations already on the network, plus the way back by rail.
    const along: number[] = [0];
    for (let i = 0; i + 1 < path.length; i++) along.push(along[i]! + cellMeters(path[i]!, path[i + 1]!));
    const indexOf = new Map<number, number>();
    path.forEach((c, i) => {
      const s = settlementByCell.get(c);
      if (s) indexOf.set(s.id, i);
    });
    for (let i = 0; i < onNet.length; i++) {
      const back = railMetersOver(links, onNet[i]!).meters;
      for (let j = i + 1; j < onNet.length; j++) {
        const m = back.get(onNet[j]!);
        if (m === undefined) continue;
        best = Math.min(best, m + Math.abs(along[indexOf.get(onNet[j]!)!]! - along[indexOf.get(onNet[i]!)!]!));
      }
    }
    return best;
  };
  const planned: PlannedLine[] = [];
  const onLandStations = (land: number): Settlement[] => (settlementsOnLand.get(land) ?? []).filter((s) => stations.has(s.id));
  const kmOnLand = new Map<number, number>();
  return {
    bridgeSpan, farApart, kmOnLand, neighboursWhy, onLandStations, plainStepCost, planned, ringClosedBy, runningOn, stationsNear,
    stopsShort,
  };
}

export type PlanCorridor = ReturnType<typeof planCorridor>;
