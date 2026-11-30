import { stage1GradePenalty } from '../rail-economics.js';
import { findNearestCell } from '../voronoi-geom.js';
import { isDryLandCell, unitVec } from './dry-land.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanDefects } from './plan-defects.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { RailLineKind } from './report.js';
import { RAILWAY_ENGINEERING_RULES, STATION_START_COS_TIERS } from './rules.js';
import { gradeForbids, type RailSearchOptions } from './search-types.js';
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
  const {
    avoid, chainByPair, dist, heMetrics, landComp, nodeNx, nodeNy, pairKeyOf, railGraph, settlementByCell, settlementById,
    settlementCells, splitAtStations, stations, tunnelRules,
  } = worldPart;
  const { cellMeters, routeLeg } = pathsPart;
  const { corridorAround, lineDefect } = defectsPart;
  const { railLinks, railMetersOver } = economyPart;
  const { RULES, clearanceOf, corridorWhy, passedWithoutCall, settlementsOnLand } = callsPart;
  const planCorridor = (a: Settlement, b: Settlement, band: Uint8Array, seedCalls: ReadonlyArray<Settlement> = []): number[] | null => {
    corridorWhy.now = 'out of attempts';
    // The start limit matters only where the line meets track already laid.
    const tiers = (railGraph.now.nodeNeighbors.get(a.cellId)?.size ?? 0) > 0 || (railGraph.now.nodeNeighbors.get(b.cellId)?.size ?? 0) > 0 || seedCalls.some((s) => stations.has(s.id))
      ? STATION_START_COS_TIERS
      : STATION_START_COS_TIERS.slice(0, 1);
    for (const startCos of tiers) {
      railGraph.now.startCos = startCos;
      const blocked: number[] = [];
      const release = (): void => {
        for (const c of blocked) avoid[c] = 0;
        blocked.length = 0;
      };
      const ends = new Set([a.cellId, b.cellId]);
      let calls: Settlement[] = seedCalls.filter((s) => !ends.has(s.cellId));
      const tried = new Set<number>(calls.map((s) => s.id));
      // Smaller places near the line's ends it calls at where it can (so a junction has stations
      // near it); one it cannot call at is passed by, not kept clear of.
      const softCalls = new Set<number>();
      const softSkip = new Set<number>();
      const keepClear = (s: Settlement): boolean => {
        if (softCalls.has(s.id)) {
          softSkip.add(s.id);
          return true;
        }
        let any = false;
        const keep = new Set([...ends, ...calls.map((c) => c.cellId)]);
        for (const c of clearanceOf(s)) {
          if (keep.has(c) || avoid[c] === 1) continue;
          avoid[c] = 1;
          blocked.push(c);
          any = true;
        }
        return any;
      };
      let result: number[] | null = null;
      let probed = false;
      for (let attempt = 0; attempt < RULES.maxCorridorAttempts; attempt++) {
        const reach = corridorAround(calls.map((s) => s.cellId), 2);
        const mask = new Uint8Array(mesh.cellCount);
        for (let c = 0; c < mesh.cellCount; c++) mask[c] = band[c] === 1 || reach[c] === 1 ? 1 : 0;
        const how: RailSearchOptions = { newOnly: true, corridor: mask, via: calls.map((s) => s.cellId) };
        const res = routeLeg(a.cellId, b.cellId, false, how);
        if (!res) {
          corridorWhy.now = 'no search within the rules';
          if (calls.length === 0) break;
          // When the line cannot be laid even without its calls, it cannot be laid with fewer of them.
          if (!probed) {
            probed = true;
            if (!routeLeg(a.cellId, b.cellId, false, { newOnly: true, corridor: mask })) break;
          }
          const k = Math.min(how.reached ?? 0, calls.length - 1);
          const drop = calls[k]!;
          calls = calls.filter((_, i) => i !== k);
          keepClear(drop);
          continue;
        }
        const path = res.path;
        const need = passedWithoutCall(path, { ends: [a, b], skip: softSkip });
        if (need) {
          if (!tried.has(need.s.id) && !ends.has(need.s.cellId)) {
            tried.add(need.s.id);
            if (need.how === 'soft') softCalls.add(need.s.id);
            // A call, in order along the line.
            const at = new Map<number, number>();
            path.forEach((c, i) => at.set(c, i));
            calls.push(need.s);
            const pos = (s: Settlement): number => at.get(s.cellId) ?? need.at;
            calls.sort((p, q) => pos(p) - pos(q) || p.id - q.id);
            continue;
          }
          if (!keepClear(need.s)) {
            corridorWhy.now = `passes ${need.s.name} and cannot keep clear`;
            break;
          }
          continue;
        }
        const defect = lineDefect(path, false);
        if (!defect) {
          // No short ring, and no second track between two stations already joined.
          const doubled = splitAtStations(path).some((seg) =>
            chainByPair.has(pairKeyOf(settlementByCell.get(seg[0]!)!.id, settlementByCell.get(seg[seg.length - 1]!)!.id)),
          );
          if (!doubled && ringClosedBy(path) >= RULES.minRingKm * 1000) {
            // Stations near each other stay near by rail.
            if (!keepsNeighboursNear(path, railLinks(splitAtStations(path)))) {
              corridorWhy.now = `leaves near stations far apart by rail (${neighboursWhy.now})`;
              break;
            }
            result = path;
            break;
          }
          const onNet = calls.findIndex((c) => stations.has(c.id));
          corridorWhy.now = doubled ? 'doubles a stretch' : 'closes a short ring';
          if (onNet < 0) break;
          const drop = calls[onNet]!;
          calls = calls.filter((_, i) => i !== onNet);
          keepClear(drop);
          continue;
        }
        if (defect.why === 'winds between two stations') {
          // A stretch the ground makes wind is cut at its bend by a call at a town there, if there is one.
          let to = defect.at + 1;
          while (to < path.length - 1 && !settlementCells.has(path[to]!)) to++;
          const ax = nodeNx[path[defect.at]!]!;
          const ay = nodeNy[path[defect.at]!]!;
          const [ux, uy] = unitVec(nodeNx[path[to]!]! - ax, nodeNy[path[to]!]! - ay);
          let bend = -1;
          let off = -1;
          for (let i = defect.at + 1; i < to; i++) {
            const o = Math.abs((nodeNx[path[i]!]! - ax) * uy - (nodeNy[path[i]!]! - ay) * ux);
            if (o > off) (off = o), (bend = i);
          }
          let town: Settlement | null = null;
          if (bend > 0) {
            const around = corridorAround([path[bend]!], 3);
            for (const s of settlementsOnLand.get(landComp[path[bend]!]!) ?? []) {
              const c = s.cellId;
              if (around[c] !== 1) continue;
              if (!s || tried.has(s.id) || ends.has(c) || calls.includes(s)) continue;
              if (!town || cellMeters(c, path[bend]!) < cellMeters(town.cellId, path[bend]!)) town = s;
            }
          }
          if (town) {
            tried.add(town.id);
            const at = new Map<number, number>();
            path.forEach((c, i) => at.set(c, i));
            calls.push(town);
            const pos = (s: Settlement): number => at.get(s.cellId) ?? bend;
            calls.sort((p, q) => pos(p) - pos(q) || p.id - q.id);
            continue;
          }
        }
        corridorWhy.now = defect.why;
        if (calls.length === 0) break;
        // Drop the call nearest the fault and keep clear of it.
        let k = 0;
        let nearest = Infinity;
        calls.forEach((s, i) => {
          const at = path.indexOf(s.cellId);
          if (at >= 0 && Math.abs(at - defect.at) < nearest) (nearest = Math.abs(at - defect.at)), (k = i);
        });
        const drop = calls[k]!;
        calls = calls.filter((_, i) => i !== k);
        keepClear(drop);
      }
      release();
      railGraph.now.startCos = STATION_START_COS_TIERS[0];
      if (result) return result;
    }
    return null;
  };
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
  /**
   * Whether laying `path` keeps every pair of stations under neighbourKm apart, on one piece, within
   * neighbourDetour times their straight distance by rail (for pairs with a station of the path).
   */
  const keepsNeighboursNear = (path: ReadonlyArray<number>, links: Map<number, Array<[number, number]>>): boolean => {
    const ids = path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!.id);
    const all = [...links.keys()];
    for (const id of ids) {
      const me = settlementById.get(id)!;
      const near = stationsNear(me, RULES.neighbourKm, all);
      if (near.length === 0) continue;
      const by = railMetersOver(links, id).meters;
      for (const o of near) {
        const m = by.get(o.id);
        if (m !== undefined && m > RULES.neighbourDetour * dist(me, o)) {
          neighboursWhy.now = `${me.name}~${o.name} ${Math.round(m / 1000)} km by rail, ${Math.round(dist(me, o) / 1000)} km straight`;
          return false;
        }
      }
    }
    return true;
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
