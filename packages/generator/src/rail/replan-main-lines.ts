import { haversineMeters } from '../det-geo.js';
import { drawnBadEnds, drawnCapitalsApart, drawnCrowded, drawnFarRoundPairs, drawnStopShortEnds } from '../rail-drawn-journeys.js';
import type { GenerateRailArgs } from './generate-args.js';
import type { ReplanChecks } from './replan-checks.js';
import type { ReplanState } from './replan-state.js';
import { railPlanReports } from './report.js';
import { DENSITY_KM, DENSITY_LIMIT, RAIL_PLAN_RULES } from './rules.js';
import type { Route } from '@fantasy-maps/core';

/** Finds the main or bulk line whose drawn track breaks a rule and can be left out with no rule broken anew. */
export function replanMainLines(args: GenerateRailArgs, statePart: ReplanState, checksPart: ReplanChecks) {
  const { existingPinnedRailRoutes, orderedSettlements, state } = args;
  const { borders, byId, crowdingLines, drawn, exporters, farLimits, landOf, lateBanned, noHomeSeats, ports, runOnFirst } = statePart;
  const { seatsPassedOverIn } = checksPart;
  /**
   * `a:b` ends of a main or bulk line whose drawn geometry creates a far-round detour, an unfixable
   * stop-short end, an idle stretch, or a winding (> 1.4x) stretch, and whose removal does not strand
   * a capital or split bordering capitals, if any.
   */
  const badMainLine = (
    routes: ReadonlyArray<Route>,
    kind: 'farRound' | 'stopShort' | 'idle' | 'winding' | 'crowded' | 'passedSeat',
    idleStretches?: ReadonlySet<string>,
  ): { ends: string[]; faults: string[] } | null => {
    const rep = railPlanReports.get(state);
    if (!rep) return null;
    const pair = (r: Route): string => `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`;
    const all = [...existingPinnedRailRoutes, ...routes];
    const seatTrack = new Set<string>();
    if (kind === 'crowded') {
      for (const l of rep.lines) if (l.kind === 'home' || l.kind === 'late') for (let k = 1; k < l.stationIds.length; k++) seatTrack.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
    }
    const skipCrowd = (r: Route): boolean => seatTrack.has(pair(r));
    const baseFar = kind === 'farRound' ? drawnFarRoundPairs(state, all, ports, farLimits, drawn) : null;
    const baseShort =
      kind === 'stopShort'
        ? new Set(
            [...drawnStopShortEnds(state, all, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn)].filter(
              (k) => runOnFirst.has(k) || lateBanned.has(k) || (rep.unreachableAhead ?? []).includes(k),
            ),
          )
        : null;
    const baseCrowded = kind === 'crowded' ? drawnCrowded(state, all, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn) : null;
    const coordsMeters = (r: Route): number => {
      if (r.lengthMeters !== undefined) return r.lengthMeters;
      const c = r.coordinates;
      let m = 0;
      for (let i = 2; i < c.length; i += 2) m += haversineMeters(c[i - 2]!, c[i - 1]!, c[i]!, c[i + 1]!, state.meta.planetRadiusMeters);
      return m;
    };
    const baseWinding =
      kind === 'winding'
        ? new Set(
            all
              .filter((r) => {
                const sa = byId.get(r.fromSettlementId);
                const sb = byId.get(r.toSettlementId);
                if (!sa || !sb) return false;
                const d = haversineMeters(sa.lon, sa.lat, sb.lon, sb.lat, state.meta.planetRadiusMeters);
                return d > 1e-6 && coordsMeters(r) > 1.4 * d;
              })
              .map(pair),
          )
        : null;
    const passedSeatPairsOf = (rs: ReadonlyArray<Route>): Set<string> => {
      const tr = new Map<number, number>();
      for (const r of rs) for (const id of [r.fromSettlementId, r.toSettlementId]) tr.set(id, (tr.get(id) ?? 0) + 1);
      const smallEnds = [...tr].filter(([id, n]) => n === 1 && byId.get(id)!.population < 5_000).map(([id]) => byId.get(id)!);
      const outSet = new Set<string>();
      for (const x of orderedSettlements) {
        if ((x.administrativeTier !== 'capital' && x.administrativeTier !== 'provincial') || tr.has(x.id)) continue;
        for (const t of smallEnds) {
          if (t.polityId === x.polityId && landOf[t.cellId] === landOf[x.cellId]) outSet.add(`${t.id}:${x.id}`);
        }
      }
      return outSet;
    };
    const basePassedPairs = kind === 'passedSeat' ? passedSeatPairsOf(all) : null;
    if (baseFar && baseFar.size === 0) return null;
    if (baseShort && baseShort.size === 0) return null;
    if (baseCrowded && baseCrowded.size === 0) return null;
    if (baseWinding && baseWinding.size === 0) return null;
    if (basePassedPairs && basePassedPairs.size === 0) return null;
    if (kind === 'idle' && (!idleStretches || idleStretches.size === 0)) return null;

    const bulkLine = new Set(rep.bulkStationIds ?? []);
    const linesOn = new Map<string, number>();
    for (const l of rep.lines) {
      const seen = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) seen.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
      for (const key of seen) linesOn.set(key, (linesOn.get(key) ?? 0) + 1);
    }
    const capIds = new Set(orderedSettlements.filter((s) => s.administrativeTier === 'capital').map((s) => s.id));
    const servedCaps = new Set<number>();
    for (const r of all) {
      if (capIds.has(r.fromSettlementId)) servedCaps.add(r.fromSettlementId);
      if (capIds.has(r.toSettlementId)) servedCaps.add(r.toSettlementId);
    }
    const baseCapApart = drawnCapitalsApart(state, all, borders, landOf);
    const baseBadEnds = drawnBadEnds(state, all, ports, exporters, bulkLine);
    const basePassedSeats = new Set(seatsPassedOverIn(routes));

    let best: { ends: string[]; faults: string[]; score: number } | null = null;
    // Prefer removing later-laid (lower-value) main/bulk lines first.
    for (let li = rep.lines.length - 1; li >= 0; li--) {
      const l = rep.lines[li]!;
      if (l.kind !== 'main' && l.kind !== 'bulk') continue;
      if (l.stationIds.length < 2) continue;
      const ends = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
      const lineEnds = l.originEnds && l.originEnds !== ends ? [ends, l.originEnds] : [ends];
      if (lineEnds.every((k) => crowdingLines.has(k))) continue;
      const own = new Set<string>();
      for (let k = 1; k < l.stationIds.length; k++) {
        const key = `${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`;
        if ((linesOn.get(key) ?? 0) <= 1) own.add(key);
      }
      if (own.size === 0) continue;
      if (kind === 'idle' && ![...own].some((k) => idleStretches!.has(k))) continue;
      if (kind === 'winding' && ![...own].some((k) => baseWinding!.has(k))) continue;
      const rest = all.filter((r) => !own.has(pair(r)));
      const restServed = new Set<number>();
      for (const r of rest) restServed.add(r.fromSettlementId).add(r.toSettlementId);
      // Never strand a capital that has rail.
      if ([...servedCaps].some((id) => !restServed.has(id))) continue;
      // Never split bordering capitals that are currently joined.
      const afterCapApart = drawnCapitalsApart(state, rest, borders, landOf);
      if ([...afterCapApart].some((k) => !baseCapApart.has(k))) continue;
      // Never introduce a new bad line end.
      const afterBadEnds = drawnBadEnds(state, rest, ports, exporters, bulkLine);
      if ([...afterBadEnds].some((k) => !baseBadEnds.has(k))) continue;
      // Never strand a provincial seat that already exhausted its fallback retries while a <5,000 town ends a line.
      if (seatsPassedOverIn(rest).some((id) => !basePassedSeats.has(id) && noHomeSeats.has(id))) continue;

      if (kind === 'farRound') {
        const afterFar = drawnFarRoundPairs(state, rest, ports, farLimits, drawn);
        if ([...afterFar].some((k) => !baseFar!.has(k))) continue;
        const fixed = [...baseFar!].filter((k) => !afterFar.has(k));
        if (fixed.length === 0) continue;
        if (fixed.length === baseFar!.size) return { ends: lineEnds, faults: fixed };
        // Prefer removing the line that fixes the most detours, breaking ties by later-laid line.
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'stopShort') {
        const afterShort = drawnStopShortEnds(state, rest, RAIL_PLAN_RULES.farKm, RAIL_PLAN_RULES.farDetour, RAIL_PLAN_RULES.drawnStopShortConeDeg, drawn);
        const fixed = [...baseShort!].filter((k) => !afterShort.has(k));
        if (fixed.length === 0) continue;
        // Strongly prefer barring the line that owns the stopping-short end station rather than the target station.
        const ownsEnd = fixed.some((k) => l.stationIds.includes(Number(k.split('>')[0])));
        const score = (ownsEnd ? 5000 : 0) + fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'crowded') {
        const afterCrowded = drawnCrowded(state, rest, DENSITY_KM, DENSITY_LIMIT, skipCrowd, drawn);
        if ([...afterCrowded].some((k) => !baseCrowded!.has(k))) continue;
        const fixed = [...baseCrowded!].filter((k) => !afterCrowded.has(k));
        if (fixed.length === 0) continue;
        if (fixed.length === baseCrowded!.size) return { ends: lineEnds, faults: fixed };
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else if (kind === 'winding') {
        const fixed = [...own].filter((k) => baseWinding!.has(k));
        return { ends: lineEnds, faults: fixed };
      } else if (kind === 'passedSeat') {
        const afterPassed = passedSeatPairsOf(rest);
        if ([...afterPassed].some((k) => !basePassedPairs!.has(k))) continue;
        const fixed = [...basePassedPairs!].filter((k) => !afterPassed.has(k));
        if (fixed.length === 0) continue;
        if (fixed.length === basePassedPairs!.size) return { ends: lineEnds, faults: fixed };
        const score = fixed.length * 1000 + li;
        if (!best || score > best.score) best = { ends: lineEnds, faults: fixed, score };
      } else {
        const fixed = [...own].filter((k) => idleStretches!.has(k));
        return { ends: lineEnds, faults: fixed };
      }
    }
    if (best) return { ends: best.ends, faults: best.faults };
    // Ring detour fallback: when two parallel main/bulk lines through the same non-seat station
    // both carry a far-round pair (so removing just one leaves the other), verify that removing
    // all main/bulk lines touching that non-seat station strictly fixes faults with zero regressions.
    if (kind === 'farRound' && baseFar) {
      const nonSeats = new Set<number>();
      for (const k of baseFar) {
        for (const id of k.split('~').map(Number)) {
          const s = byId.get(id);
          if (s && s.administrativeTier !== 'capital' && s.administrativeTier !== 'provincial') nonSeats.add(id);
        }
      }
      for (const sid of nonSeats) {
        const touch = rep.lines.filter(
          (l) => (l.kind === 'main' || l.kind === 'bulk') && l.stationIds.length >= 2 && l.stationIds.includes(sid),
        );
        if (touch.length < 2) continue;
        const endsList: string[] = [];
        const own = new Set<string>();
        for (const l of touch) {
          const e = `${Math.min(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}:${Math.max(l.stationIds[0]!, l.stationIds[l.stationIds.length - 1]!)}`;
          if (!crowdingLines.has(e) && !endsList.includes(e)) endsList.push(e);
          for (let k = 1; k < l.stationIds.length; k++) {
            const key = `${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`;
            if ((linesOn.get(key) ?? 0) <= 1) own.add(key);
          }
        }
        if (endsList.length === 0 || own.size === 0) continue;
        const rest = all.filter((r) => !own.has(pair(r)));
        const restServed = new Set<number>();
        for (const r of rest) restServed.add(r.fromSettlementId).add(r.toSettlementId);
        if ([...servedCaps].some((id) => !restServed.has(id))) continue;
        if ([...drawnCapitalsApart(state, rest, borders, landOf)].some((k) => !baseCapApart.has(k))) continue;
        if ([...drawnBadEnds(state, rest, ports, exporters, bulkLine)].some((k) => !baseBadEnds.has(k))) continue;
        if (seatsPassedOverIn(rest).some((id) => !basePassedSeats.has(id) && noHomeSeats.has(id))) continue;
        const afterFar = drawnFarRoundPairs(state, rest, ports, farLimits, drawn);
        if ([...afterFar].some((k) => !baseFar.has(k))) continue;
        const fixed = [...baseFar].filter((k) => !afterFar.has(k));
        if (fixed.length > 0) return { ends: endsList, faults: fixed };
      }
    }
    return null;
  };
  return { badMainLine };
}

export type ReplanMainLines = ReturnType<typeof replanMainLines>;
