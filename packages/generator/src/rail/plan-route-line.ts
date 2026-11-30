import { haversineMeters } from '../det-geo.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanCalls } from './plan-calls.js';
import type { PlanEconomy } from './plan-economy.js';
import type { PlanLegSearch } from './plan-leg-search.js';
import type { LegQuery, PlanLegs } from './plan-legs.js';
import { LEG_MEMO_PER_KEY, type LegMemoEntry } from './plan-memo.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import type { RailLineKind } from './report.js';
import { STATION_START_COS_TIERS } from './rules.js';
import type { Settlement } from '@fantasy-maps/core';

/** A whole line routed through its calls, leg by leg, and laid. */
export function planRouteLine(
  args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld, economyPart: PlanEconomy, callsPart: PlanCalls, legsPart: PlanLegs,
  legSearchPart: PlanLegSearch,
) {
  const { memo } = args;
  const { mesh, report } = reportPart;
  const { R, dist, landComp, pairKeyOf, railGraph, settlementByCell, settlementById, settlementCells, splitAtStations } = worldPart;
  const { pathMeters } = economyPart;
  const { RULES, bandsWithin, clearanceOf, isCallingPlace, keptCorridors, placesPassed } = callsPart;
  const {
    dirOf, junctionsAllowed, layPlanned, legSigA, legSigB, legStats, legTouched, signLeg, villagesPassedAsLastResort, villagesToPass,
  } = legsPart;
  const { searchLegAnew } = legSearchPart;
  /** Cheapest leg within the rules (see searchLegAnew); a search an earlier plan made over the same track and ground is read back. */
  const searchLeg = (q: LegQuery): number[] | null => {
    let key = `${q.from}|${q.after}|${q.land}|${q.maxStates ?? 0}|${railGraph.now.startCos}|${junctionsAllowed.now ? 1 : 0}|${q.inDir ? `${q.inDir[0]},${q.inDir[1]}` : ''}`;
    for (const [cell, extra] of q.goals) key += `|${cell}:${extra}`;
    let list = memo.legs.get(key);
    if (list) {
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]!;
        signLeg(q, e.cells, e.buckets);
        if (legSigA.now !== e.sigA || legSigB.now !== e.sigB) continue;
        e.round = memo.round;
        legStats.now = e.stats;
        return e.out ? e.out.slice() : null;
      }
    }
    legTouched.now = [];
    const bucketsRead: number[] = [];
    railGraph.now.recordBuckets(bucketsRead);
    let out: number[] | null;
    try {
      out = searchLegAnew(q);
    } finally {
      railGraph.now.recordBuckets(null);
    }
    const entry: LegMemoEntry = { cells: Int32Array.from(legTouched.now), buckets: Int32Array.from(bucketsRead), sigA: 0, sigB: 0, out: out ? out.slice() : null, stats: legStats.now, round: memo.round };
    signLeg(q, entry.cells, entry.buckets);
    entry.sigA = legSigA.now;
    entry.sigB = legSigB.now;
    if (!list) memo.legs.set(key, (list = []));
    list.push(entry);
    if (list.length > LEG_MEMO_PER_KEY) list.shift();
    return out;
  };
  /**
   * Degrees of latitude beyond which a cell is farther than `reach` metres from a place, whatever its
   * longitude (a tenth of a percent over, so no cell the ellipse test would take is left out).
   */
  const ellipseLatClear = (reach: number): number => (reach / R) * (180 / Math.PI) * 1.001 + 1e-9;
  /** Settlements a path passes through (its stations), in order. */
  const stopsOn = (path: ReadonlyArray<number>): Settlement[] => path.filter((c) => settlementCells.has(c)).map((c) => settlementByCell.get(c)!);
  /**
   * A line through `stops` (settlements in order), leg by leg as one alignment: each leg carries
   * on from the heading the last one arrived with. Every place the line passes becomes a call and
   * the line is searched again; a call that cannot be made is dropped and kept clear of.
   * `endGoals`, when given, replaces the last stop: the line may end at any of those cells.
   *
   * While villagesPassedAsLastResort is set (the last try at joining bordering capitals), the line
   * passes the villages in villagesToPass without calling, and one that cannot be laid is tried
   * again passing as well one village it dropped (see routeLineOnce's `passBy`), the villages in
   * the order they were dropped.
   */
  const routeLine = (
    stopsIn: ReadonlyArray<Settlement>,
    band: Uint8Array | null,
    opts: { endGoals?: ReadonlyMap<number, number>; fixed?: ReadonlySet<number>; clear?: ReadonlyArray<number> } = {},
  ): { path: number[]; why: string } | { path: null; why: string } => {
    const base = villagesPassedAsLastResort.now && villagesToPass.size > 0 ? villagesToPass : null;
    const first = routeLineOnce(stopsIn, band, opts, base);
    if (first.path || !villagesPassedAsLastResort.now) return first;
    const ends = new Set([stopsIn[0]!.id, stopsIn[stopsIn.length - 1]!.id]);
    const villages = first.cleared.filter((id) => !ends.has(id) && !isCallingPlace(settlementById.get(id)!)).slice(0, RULES.lastResortPassTries);
    for (const id of villages) {
      const r = routeLineOnce(stopsIn, band, opts, new Set([...villagesToPass, id]));
      if (r.path) return r;
    }
    return first;
  };
  /**
   * routeLine's search. `passBy`, when given, holds villages the line may pass without calling
   * (owner, 2026-11-27, Magderfurg: where a village beside the only way through cannot be called at
   * within the rules, the line passes it rather than leave two networks apart): they are no stops,
   * and only their own cells are kept clear. Returns, with the result, the places dropped and kept clear of, in
   * the order they were dropped.
   */
  const routeLineOnce = (
    stopsIn: ReadonlyArray<Settlement>,
    band: Uint8Array | null,
    opts: { endGoals?: ReadonlyMap<number, number>; fixed?: ReadonlySet<number>; clear?: ReadonlyArray<number> },
    passBy: ReadonlySet<number> | null,
  ): ({ path: number[]; why: string } | { path: null; why: string }) & { cleared: number[] } => {
    const land = landComp[stopsIn[0]!.cellId]!;
    let stops = passBy ? stopsIn.filter((s, i) => !passBy.has(s.id) || i === 0 || i === stopsIn.length - 1) : stopsIn.slice();
    const fixed = new Set<number>(opts.fixed ?? []);
    fixed.add(stops[0]!.id);
    if (!opts.endGoals) fixed.add(stops[stops.length - 1]!.id);
    const forbid = new Uint8Array(mesh.cellCount);
    const cleared = new Set<number>((opts.clear ?? []).filter((id) => !passBy?.has(id)));
    const droppedOrder: number[] = [];
    const keepClear = (): void => {
      for (const id of cleared) for (const c of clearanceOf(settlementById.get(id)!)) forbid[c] = 1;
      for (const id of passBy ?? []) forbid[settlementById.get(id)!.cellId] = 1;
    };
    keepClear();
    const legFailures = new Map<number, number>();
    /** Legs found winding, by station pair: searched again kept to the ellipse a straight-enough stretch fits in. */
    const ellipse = new Map<string, Uint8Array>();
    let why = '';
    for (let attempt = 0; attempt < 14; attempt++) {
      const path: number[] = [stops[0]!.cellId];
      let inDir: [number, number] | null = null;
      let failedAt = -1;
      for (let i = 1; i < stops.length; i++) {
        const last = i === stops.length - 1;
        const goals = last && opts.endGoals ? opts.endGoals : new Map([[stops[i]!.cellId, 0]]);
        const ell = ellipse.get(pairKeyOf(stops[i - 1]!.id, stops[i]!.id));
        let legBand = band;
        if (ell && ell.length > 0) {
          // The ellipse's cells that are in the band too. With no band that is the ellipse itself; with
          // a kept corridor (only read, like the ellipse) the two together are kept as well.
          const keptWith = band !== null && keptCorridors.has(band) ? (bandsWithin.get(ell) ?? bandsWithin.set(ell, new WeakMap()).get(ell)!) : null;
          const had = band === null ? ell : keptWith?.get(band);
          if (had) legBand = had;
          else {
            legBand = new Uint8Array(mesh.cellCount);
            for (let c = 0; c < mesh.cellCount; c++) legBand[c] = ell[c] === 1 && (band === null || band[c] === 1) ? 1 : 0;
            if (keptWith && band !== null) keptWith.set(band, legBand);
          }
        }
        const leg = searchLeg({
          from: path[path.length - 1]!,
          inDir,
          goals,
          after: last ? -1 : stops[i + 1]!.cellId,
          band: legBand,
          forbid,
          land,
        });
        if (!leg) {
          failedAt = i;
          break;
        }
        // Track laid so far by this line is off limits to its own later legs.
        for (const c of leg) forbid[c] = 1;
        path.push(...leg.slice(1));
        inDir = dirOf(leg[leg.length - 2]!, leg[leg.length - 1]!);
      }
      if (failedAt >= 0 && ellipse.get(pairKeyOf(stops[failedAt - 1]!.id, stops[failedAt]!.id))?.length) {
        // The leg cannot be straightened within the 1.3x ellipse: try 1.37x before relaxing to full band.
        const pairK = pairKeyOf(stops[failedAt - 1]!.id, stops[failedAt]!.id);
        const curEll = ellipse.get(pairK)!;
        const sa = stops[failedAt - 1]!;
        const sb = stops[failedAt]!;
        const wideKey = `${sa.id}>${sb.id}:w`;
        if (!memo.ellipse.has(wideKey) || curEll !== memo.ellipse.get(wideKey)) {
          let wide = memo.ellipse.get(wideKey);
          if (!wide) {
            wide = new Uint8Array(mesh.cellCount);
            const reach = 1.37 * dist(sa, sb);
            const latClear = ellipseLatClear(reach);
            for (let c = 0; c < mesh.cellCount; c++) {
              const lon = mesh.cellLon[c]!;
              const lat = mesh.cellLat[c]!;
              if (Math.abs(lat - sa.lat) > latClear || Math.abs(lat - sb.lat) > latClear) continue;
              if (haversineMeters(sa.lon, sa.lat, lon, lat, R) + haversineMeters(lon, lat, sb.lon, sb.lat, R) <= reach) wide[c] = 1;
            }
            wide[sa.cellId] = 1;
            wide[sb.cellId] = 1;
            memo.ellipse.set(wideKey, wide);
          }
          ellipse.set(pairK, wide);
        } else {
          ellipse.set(pairK, new Uint8Array(0));
        }
        forbid.fill(0);
        keepClear();
        continue;
      }
      if (failedAt >= 0) {
        // Drop the call nearest the failure that is not fixed; with none left the line fails.
        // Of the two, the smaller place's call goes first (a major place keeps its call longest),
        // unless the larger has failed a leg before: then the trouble is reaching it.
        const pair = [failedAt, failedAt - 1]
          .filter((i) => !(opts.endGoals && i === stops.length - 1))
          .map((i) => stops[i]!)
          .filter((s) => s && !fixed.has(s.id));
        for (const s of pair) legFailures.set(s.id, (legFailures.get(s.id) ?? 0) + 1);
        const victim =
          pair.find((s) => legFailures.get(s.id)! >= 2 && pair.length > 1 && s.population >= Math.max(...pair.map((p) => p.population))) ??
          pair.sort((x, y) => x.population - y.population || x.id - y.id)[0];
        if (!victim) return { path: null, why: why || `no leg ${stops[failedAt - 1]!.name}–${stops[failedAt]!.name} (${legStats.now})`, cleared: droppedOrder };
        why = `could not call at ${victim.name}`;
        report.skipped.push({ targetId: victim.id, why: `call dropped by ${stops[0]!.name}–${stops[stops.length - 1]!.name}: no leg ${stops[failedAt - 1]!.name}–${stops[failedAt]!.name} (${legStats.now})`, score: 0 });
        stops = stops.filter((s) => s !== victim);
        cleared.add(victim.id);
        droppedOrder.push(victim.id);
        forbid.fill(0);
        keepClear();
        continue;
      }
      if (path.length < 2) return { path: null, why: 'no line', cleared: droppedOrder };
      const allPassed = placesPassed(path);
      // A settlement previously dropped as a call must stay clear of the line (not brushed via shared track).
      const brushedCleared = allPassed.find((n) => cleared.has(n.s.id) && !passBy?.has(n.s.id));
      if (brushedCleared) return { path: null, why: `could not keep clear of ${brushedCleared.s.name}`, cleared: droppedOrder };
      const passed = allPassed.filter((n) => !cleared.has(n.s.id) && !passBy?.has(n.s.id));
      if (passed.length === 0) {
        // No stretch between two stations winds: a winding one is searched again within its ellipse.
        let winding = false;
        for (const seg of splitAtStations(path)) {
          const a = settlementByCell.get(seg[0]!)!;
          const b = settlementByCell.get(seg[seg.length - 1]!)!;
          if (pathMeters(seg) <= 1.33 * dist(a, b)) continue;
          const key = pairKeyOf(a.id, b.id);
          if (ellipse.has(key)) continue;
          // The ellipse between two places is the same whenever it is asked for: kept (it is only read).
          const maskKey = `${a.id}>${b.id}`;
          let mask = memo.ellipse.get(maskKey);
          if (!mask) {
            mask = new Uint8Array(mesh.cellCount);
            const reach = 1.3 * dist(a, b);
            const latClear = ellipseLatClear(reach);
            for (let c = 0; c < mesh.cellCount; c++) {
              const lon = mesh.cellLon[c]!;
              const lat = mesh.cellLat[c]!;
              if (Math.abs(lat - a.lat) > latClear || Math.abs(lat - b.lat) > latClear) continue;
              if (haversineMeters(a.lon, a.lat, lon, lat, R) + haversineMeters(lon, lat, b.lon, b.lat, R) <= reach) mask[c] = 1;
            }
            mask[a.cellId] = 1;
            mask[b.cellId] = 1;
            memo.ellipse.set(maskKey, mask);
          }
          ellipse.set(key, mask);
          winding = true;
        }
        if (!winding) return { path, why: '', cleared: droppedOrder };
        stops = stopsOn(path);
        if (opts.endGoals) {
          stops.pop();
          stops.push(settlementByCell.get(path[path.length - 1]!)!);
        }
        forbid.fill(0);
        keepClear();
        continue;
      }
      // Insert each passed place between the stops either side of where it is passed.
      const indexOfStop = new Map<number, number>();
      path.forEach((c, i) => {
        const s = settlementByCell.get(c);
        if (s && !indexOfStop.has(s.id)) indexOfStop.set(s.id, i);
      });
      const seq: Array<{ s: Settlement; at: number }> = stopsOn(path).map((s) => ({ s, at: indexOfStop.get(s.id)! }));
      // Keep only the planned stops (and calls made on the way) and add the new ones.
      for (const n of passed) seq.push({ s: n.s, at: n.at + 0.5 });
      seq.sort((p, q) => p.at - q.at || p.s.id - q.s.id);
      const seen = new Set<number>();
      stops = seq.filter((x) => (seen.has(x.s.id) ? false : (seen.add(x.s.id), true))).map((x) => x.s);
      if (opts.endGoals) {
        // The end is wherever the line reached; keep searching to the same goal set.
        stops.pop();
        stops.push(settlementByCell.get(path[path.length - 1]!)!);
      }
      forbid.fill(0);
      keepClear();
    }
    return { path: null, why: why || 'calls did not settle', cleared: droppedOrder };
  };
  // New track may carry on from a station's track at up to the open-country limit, at a cost.
  railGraph.now.startCos = STATION_START_COS_TIERS[1];
  const report2 = report;
  const linePaths: Array<{ path: number[]; kind: RailLineKind; trunk: boolean; land: number; seat?: number; originEnds?: string }> = [];
  /** Stations a line crosses across their axis: the way its track to each neighbouring station (by cell) leaves. */
  const crossingTangent = new Map<number, Array<{ far: number; dir: [number, number] }>>();
  const lay = (path: number[], kind: RailLineKind, trunk: boolean): void => {
    layPlanned(path, kind);
    linePaths.push({ path, kind, trunk, land: landComp[path[0]!]! });
  };
  return { crossingTangent, linePaths, routeLine, stopsOn };
}

export type PlanRouteLine = ReturnType<typeof planRouteLine>;
