import { drawnBadEnds, drawnCapitalsApart, drawnCrowded, drawnFarRoundPairs, drawnStopShortEnds } from '../rail-drawn-journeys.js';
import type { GenerateRailArgs } from './generate-args.js';
import type { ReplanState } from './replan-state.js';
import { type RailLineKind, railPlanReports } from './report.js';
import { DENSITY_KM, DENSITY_LIMIT, RAIL_PLAN_RULES } from './rules.js';
import type { Route } from '@fantasy-maps/core';

/**
 * The checks a plan is read with once drawn: home lines far round, a line crowding a station, branches moved badly, seats passed over.
 */
export function replanChecks(args: GenerateRailArgs, statePart: ReplanState) {
  const { existingPinnedRailRoutes, orderedSettlements, state } = args;
  const { borders, byId, crowdingLines, drawn, exporters, farLimits, landOf, ports } = statePart;
  /** Provincial seats without rail while a place of their polity under 5,000 on their landmass ends a line, in `routes`. */
  const seatsPassedOverIn = (routes: ReadonlyArray<Route>): number[] => {
    const tracks = new Map<number, number>();
    for (const r of [...existingPinnedRailRoutes, ...routes]) for (const id of [r.fromSettlementId, r.toSettlementId]) tracks.set(id, (tracks.get(id) ?? 0) + 1);
    const ends = [...tracks].filter(([id, n]) => n === 1 && byId.get(id)!.population < 5_000).map(([id]) => byId.get(id)!);
    return orderedSettlements
      .filter((x) => x.administrativeTier === 'provincial' && !tracks.has(x.id))
      .filter((x) => ends.some((t) => t.polityId === x.polityId && landOf[t.cellId] === landOf[x.cellId]))
      .map((x) => x.id);
  };
  /** Seats whose home line, as drawn in `routes`, adds a journey far round by rail. */
  const homeLinesFarRound = (routes: ReadonlyArray<Route>): Array<{ seat: number; late: boolean; call: boolean; join: boolean; stations: number[]; faults: string[] }> => {
    const rep = railPlanReports.get(state);
    const homes: Array<{ kind: RailLineKind; stationIds: number[]; seatId?: number; call?: boolean; join?: boolean }> = [
      ...(rep?.lines ?? []).filter((l) => l.kind === 'home' || l.kind === 'late'),
      ...(rep?.seatCalls ?? []).map((c) => ({ kind: 'late' as RailLineKind, stationIds: c.stationIds, seatId: c.seatId, call: true })),
      ...(rep?.relaxedJoins ?? []).map((c) => ({ kind: 'late' as RailLineKind, stationIds: c.stationIds, seatId: c.seatId, join: true })),
    ];
    if (homes.length === 0) return [];
    const all = [...existingPinnedRailRoutes, ...routes];
    // Track of home and late lines is not held to the crowding limit (a seat's way home, its first rail).
    const seatTrack = new Set<string>();
    for (const h of homes) for (let k = 1; k < h.stationIds.length; k++) seatTrack.add(`${Math.min(h.stationIds[k - 1]!, h.stationIds[k]!)}:${Math.max(h.stationIds[k - 1]!, h.stationIds[k]!)}`);
    const skipCrowd = (r: Route): boolean => seatTrack.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
    const bulkLine = new Set(rep?.bulkStationIds ?? []);
    const unreachable = new Set(rep?.unreachableAhead ?? []);
    const baseFar = drawnFarRoundPairs(state, all, ports, farLimits, drawn);
    const baseShort = new Set<string>();
    for (const k of drawnStopShortEnds(state, all, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)) {
      if (!unreachable.has(k)) baseShort.add(k);
    }
    const baseEnds = drawnBadEnds(state, all, ports, exporters, bulkLine);
    const baseCapApart = drawnCapitalsApart(state, all, borders, landOf);
    const baseCrowd = drawnCrowded(state, all, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn);
    const withAll = new Set<string>([...baseFar, ...baseShort, ...baseEnds, ...baseCapApart, ...baseCrowd]);
    if (withAll.size === 0) return [];

    /** Re-evaluates only the rule classes that actually faulted in `withAll`. */
    const drawnBad = (rs: ReadonlyArray<Route>, capApart?: Set<string>): Set<string> => {
      const set = baseFar.size > 0 ? drawnFarRoundPairs(state, rs, ports, farLimits, drawn) : new Set<string>();
      if (baseShort.size > 0) {
        for (const k of drawnStopShortEnds(state, rs, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)) {
          if (!unreachable.has(k)) set.add(k);
        }
      }
      if (baseEnds.size > 0) for (const k of drawnBadEnds(state, rs, ports, exporters, bulkLine)) set.add(k);
      if (baseCapApart.size > 0) for (const k of capApart ?? drawnCapitalsApart(state, rs, borders, landOf)) set.add(k);
      if (baseCrowd.size > 0) for (const k of drawnCrowded(state, rs, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn)) set.add(k);
      return set;
    };
    const bad: Array<{ seat: number; late: boolean; call: boolean; join: boolean; stations: number[]; faults: string[] }> = [];
    // A stretch another planned line runs over too is not this line's alone: a line laid out over
    // track already there (out to a junction, or on through it) lists every station on that track,
    // and taking that track away would take the other lines' faults with it.
    const linesOn = new Map<string, number>();
    for (const l of rep?.lines ?? []) {
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) own.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      for (const key of own) linesOn.set(key, (linesOn.get(key) ?? 0) + 1);
    }
    for (const h of homes) {
      const pairs = new Set<string>();
      for (let k = 1; k < h.stationIds.length; k++) {
        const key = `${Math.min(h.stationIds[k - 1]!, h.stationIds[k]!)}:${Math.max(h.stationIds[k - 1]!, h.stationIds[k]!)}`;
        if ((linesOn.get(key) ?? 0) <= 1) pairs.add(key);
      }
      if (pairs.size === 0) continue;
      const withoutRoutes = all.filter((r) => !pairs.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`));
      // Never drop a capital-joining link if doing so would split bordering capitals.
      let afterCapApart: Set<string> | undefined;
      if (h.join) {
        afterCapApart = drawnCapitalsApart(state, withoutRoutes, borders, landOf);
        if ([...afterCapApart].some((k) => !baseCapApart.has(k))) continue;
      }
      const without = drawnBad(withoutRoutes, afterCapApart);
      const seatId = h.seatId ?? h.stationIds[0]!;
      const faults = [...withAll].filter((k) => !without.has(k));
      if (faults.length > 0) bad.push({ seat: seatId, late: h.kind === 'late', call: !!h.call, join: !!h.join, stations: h.stationIds.filter((x) => x !== seatId), faults });
    }
    return bad;
  };
  /** `a:b` ends of a main or bulk line whose track crowds a station on the drawn track and whose stations all keep rail without it, if any. */
  const crowdingLine = (routes: ReadonlyArray<Route>): string | null => {
    const rep = railPlanReports.get(state);
    if (!rep) return null;
    const pair = (r: Route): string => `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const seatTrack = new Set<string>();
    for (const l of rep.lines) if (l.kind === 'home' || l.kind === 'late') for (let k = 1; k < l.stationIds.length; k++) seatTrack.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
    const skip = (r: Route): boolean => seatTrack.has(pair(r));
    const all = [...existingPinnedRailRoutes, ...routes];
    const crowded = drawnCrowded(state, all, DENSITY_KM, DENSITY_LIMIT, skip, drawn);
    if (crowded.size === 0) return null;
    for (const l of rep.lines) {
      if (l.kind !== 'main' && l.kind !== 'bulk') continue;
      const ends = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
      if (crowdingLines.has(ends)) continue;
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) own.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      const rest = all.filter((r) => !own.has(pair(r)));
      const served = new Set<number>();
      for (const r of rest) served.add(r.fromSettlementId).add(r.toSettlementId);
      if (!l.stationIds.every((id) => served.has(id))) continue;
      const after = drawnCrowded(state, rest, DENSITY_KM, DENSITY_LIMIT, skip, drawn);
      if ([...crowded].some((k) => !after.has(k)) && [...after].every((k) => crowded.has(k))) return ends;
    }
    return null;
  };
  /** `end>to` of each moved branch whose station left behind (the one it left) stops short or ends a line where none may end, in `routes`. */
  const movedBranchesBad = (routes: ReadonlyArray<Route>): string[] => {
    const moved = railPlanReports.get(state)?.movedBranches ?? [];
    if (moved.length === 0) return [];
    const all = [...existingPinnedRailRoutes, ...routes];
    const keys = new Set([...drawnStopShortEnds(state, all, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.stopShortConeDeg, drawn), ...drawnBadEnds(state, all, ports, exporters, new Set(railPlanReports.get(state)?.bulkStationIds ?? []))]);
    const bad: string[] = [];
    for (const m of moved) if ([...keys].some((k) => k.startsWith(`${m.fromId}>`) || k === `end:${m.fromId}`)) bad.push(`${m.endId}>${m.toId}`);
    return bad;
  };
  return { crowdingLine, homeLinesFarRound, movedBranchesBad, seatsPassedOverIn };
}

export type ReplanChecks = ReturnType<typeof replanChecks>;
