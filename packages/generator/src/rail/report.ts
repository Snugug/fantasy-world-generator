// The report of a rail plan, kept beside its world.
import { riverThresholdFor } from '../road-graph.js';
import { precomputeHalfEdgeMetrics } from './half-edge-metrics.js';
import type { HalfEdgeMetrics } from './step-ground.js';
import type { WorldState } from '@fantasy-maps/core';

/** `home`: a line joining a seat to its capital at home (see the home lines in planEngineeredRailRoutes). */
/** `late`: a line laid in the major places' second pass (rings left out of the detour limits). */
export type RailLineKind = 'bulk' | 'main' | 'link' | 'home' | 'late';

/** What the last rail plan for a world built and what it left out, for reports and tests. */
export interface RailPlanReport {
  /** The rail a landmass is to have, km, by landmass: its share of the paved road there. */
  capKm: Record<string, number>;
  /** Rail laid on each landmass, km, by the same key. */
  chargedKm: Record<string, number>;
  /** The mature plan's lines in the order they were planned, before the build list is cut (kind, stations, km). */
  planned: Array<{ kind: RailLineKind; stationIds: number[]; km: number }>;
  /** Lines in the order they were laid, with what each costs and would carry. */
  /** `seatId`: for a home or late line, the seat it was laid to join. */
  lines: Array<{ kind: RailLineKind; stationIds: number[]; km: number; costKm: number; tonnes: number; score: number; seatId?: number; originEnds?: string }>;
  /** Lines considered and not laid, with the reason and the score they had. */
  skipped: Array<{ targetId: number; why: string; score: number }>;
  /** Stations of bulk exporters' own lines to a port. */
  bulkStationIds: number[];
  /** Seats a stretch was re-laid to call at (the seat calls pass): the stretch's two stations and the seat between. */
  seatCalls?: Array<{ seatId: number; stationIds: number[] }>;
  /** `end>station` a line end points at that no line within the rules reaches from it (no stop-short). */
  unreachableAhead?: string[];
  /**
   * Line ends that stopped short on the drawn track run on to the station they pointed at, on a
   * second try (owner, 2026-11-22: a line ending pointed at a station runs on to it; laid for the
   * line's shape, whatever the trade): the end, the station and the run-on's stations.
   */
  runOns?: Array<{ endId: number; toId: number; stationIds: number[] }>;
  /** Joins of bordering capitals laid on a second try (held as a late line): the capital and the line's stations. */
  relaxedJoins?: Array<{ seatId: number; stationIds: number[] }>;
  /**
   * Joins of bordering capitals laid as a last resort, passing a village without calling there
   * (owner, 2026-11-27): the two capitals, the village and the line's stations.
   */
  villagesPassed?: Array<{ capitalIds: [number, number]; villageIds: number[]; stationIds: number[] }>;
  /**
   * Stretches the straightening could not pull straight end to end, keyed `a:b` (station ids, a < b), with
   * the rule that held the straight line back (owner ruling 2026-11-20: straight only where no dearer
   * on the ground and within every track rule).
   */
  notStraight?: Record<string, string>;
  /**
   * Lines the drawn-network checks barred between plans, in order: what was barred (seat or line
   * ends, by station ids), the check, and the faults it found (owner, 2026-11-27: an important line
   * is never dropped without its reason on record).
   */
  barredLines?: Array<{ what: string; ids: number[]; check: string; faults: string[] }>;
  /** Dead-end branches laid again (the jogging branches pass): the dead end, the station it left and the one it joined. */
  movedBranches?: Array<{ endId: number; fromId: number; toId: number }>;
  /** The mature plan's build order: units of lines by landmass, laid whole or not at all. */
  order: Array<{ land: number; lines: Array<{ kind: RailLineKind; stationIds: number[]; km: number }> }>;
  /** Pairs of stations near each other and far apart by rail that no link was laid between. */
  gapsLeft: Array<{ aId: number; bId: number; straightKm: number; railKm: number; why: string; score: number }>;
}

export const railPlanReports = new WeakMap<WorldState, RailPlanReport>();

/** By world: tonnes a year a settlement would send or receive by rail through a given station (see `railFeederTonnesFor`). */
export const railFeederTonnes = new WeakMap<WorldState, (stationId: number, settlementId: number, legCost: number) => number>();

/**
 * Tonnes a year that settlement `settlementId` would send to, or receive from, other stations by
 * rail through station `stationId`, for the rail last planned for `state`: each of its demand pairs
 * with a station other than this one, times the share rail wins when the journey costs `legCost`
 * per tonne by road to the station plus the journey by rail from it. 0 when no rail was planned.
 */
export function railFeederTonnesFor(state: WorldState): (stationId: number, settlementId: number, legCost: number) => number {
  return railFeederTonnes.get(state) ?? (() => 0);
}

/** Test seam: the per-half-edge metrics the planner prices steps with, on a world with nothing barred. */
export function halfEdgeMetricsFor(state: WorldState): HalfEdgeMetrics {
  const m = precomputeHalfEdgeMetrics(state, riverThresholdFor(state));
  for (let he = 0; he < m.origin.length; he++) m.ensure(he);
  return m;
}

/** The report of the last rail plan made for `state`, if rail was planned for it. */
export function railPlanReportFor(state: WorldState): RailPlanReport | undefined {
  return railPlanReports.get(state);
}

/**
 * Gives `state` the report of the plan that built its rail. For a world read back from storage (the
 * tests keep generated worlds on disk): the report is kept beside a world, not in it. The feeder
 * tonnes (`railFeederTonnesFor`) cannot be kept that way; `feederTonnes` stands in for them, so a
 * caller can make asking for them on such a world fail loudly instead of answering nothing.
 */
export function restoreRailPlanReport(
  state: WorldState,
  report: RailPlanReport,
  feederTonnes?: (stationId: number, settlementId: number, legCost: number) => number,
): void {
  railPlanReports.set(state, report);
  if (feederTonnes) railFeederTonnes.set(state, feederTonnes);
}
