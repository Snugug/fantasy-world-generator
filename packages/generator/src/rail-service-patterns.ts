import {
  resolveSettlementScaleBand,
  VICTORIAN_RAIL_PARAMS,
  type RailEraParams,
  type RailService,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { busiestSectionPassengers, expressTrainsPerDay, gravityTripsPerDay, isMainLine, kmAlong, type ServiceLevelContext } from './rail-service-levels.js';

/**
 * Victorian stopping patterns: which trains run over a line besides its all-stations trains, and
 * how they are drawn (research_notes/Victorian train service patterns/service_patterns.md; owner,
 * 2026-11-25: "Follow the era is OK as long as there are clear, reliable, generative rules and
 * reasons for each type"). Every rule reads only the services' stations, the settlements and the
 * era's values (`RailEraParams`, tagged S sourced / B borrowed / E estimate), never anything stored
 * per line, so the patterns follow when users edit lines.
 *
 * Rule 1, short workings folded into their line. A service whose stretches are a run of another
 * service's (the same line, or part of it), or are that and one stretch beyond its end (the same line
 * but for one station at an end), of the same kind, is not drawn as a line of its own: it is recorded
 * on the longer one as a short working (`RailService.shortWorkings`, with the trains it would run),
 * and the longer line runs at least as many trains as it would. Longest lines are taken first; of two
 * as long, the lower id. Applies to passenger and goods services alike. Reason: Victorian timetables
 * showed a train turning back short (the L&B's Wolverton train, 1838) as a column of the line's own
 * table, not as another line; the goods note gives no reason to treat goods workings otherwise.
 *
 * Rule 2, expresses. Over each all-stations line, an express runs from its first to its last
 * express town (a city or metropolis by `resolveSettlementScaleBand`, or a capital or provincial
 * seat), calling there and at the express towns and junctions between (a junction: a station with
 * three or more tracks at which another line calls), where
 *  - it passes at least `expressMinSkippedStations` stations without calling;
 *  - the time it saves, stations passed x (`dwellMinutes` + `stopPenaltyMinutes`), is at least
 *    `expressMinMinutesSaved`;
 *  - there is a reason to run it: its riders, `expressDemandShare` of the gravity trips among its
 *    calls over its busiest section, fill at least one carriage (seatsPerCarriage x loadFactor: no
 *    train is run for less), or both its ends are seats of government (a capital or provincial
 *    seat), so it carries the mails between them (the L&B's two mail trains of 1838 ran for the Post
 *    Office, calling only at the principal towns, whatever their passengers).
 * Its trains a day are those riders in trains, at least 1, at most `maxExpressTrains`; the riders it
 * takes are taken off the all-stations trains, which keep their floor (and the 1844 Act's
 * `minStoppingTrains`). Its `stationIds` are its calls, its `routeIds` every stretch it runs over: the
 * stations on them that are not calls it passes without stopping (core `stationsAlongService`). An
 * express that runs over a run of another express's stretches is folded into it (rule 1). An express
 * runs within one line: lines are cut at hubs for length (rail-services.ts R15), and an express on to
 * the next line would be a line longer than the caps. Reasons: the L&B mails of 1838 called only at
 * Tring, Wolverton, Weedon and Coventry, its principal towns, beside all-stations mixed trains; the
 * GWR's 1845 Exeter express called at four; an express is worth running only where it is faster by a
 * margin travellers would pay for (the separately fared L&B express, 1845) and has riders to fill it.
 *
 * Rule 3, through carriages onto branches. Where an all-stations line ends at a junction on which a
 * main line (an express, or an all-stations line that `isMainLine`) calls without running over the
 * branch's last stretch, and the gravity trips a day between the main line's express towns and the
 * branch's stations (km along the main line to the junction and along the branch from it) fill at
 * least one carriage (seatsPerCarriage x loadFactor), the main line's trains carry through carriages
 * for the branch: recorded on the branch (`RailService.throughPortions`), the branch staying drawn as
 * its own line. Of the main lines there, an express first, then the one with most trains, then the
 * lowest id. Its trains a day: one per carriage-load of those trips, at most the main line's and the
 * branch's trains. Reasons: slip coaches (from 1858) and through carriages (the Flying Dutchman's
 * Weymouth and Torquay coaches, 1862) took main-line travellers on to branch towns without a change;
 * the branch kept its own all-stations trains, which worked the slipped coaches on, so it stays a
 * line of the map. One carriage-load: a carriage is the smallest thing that can be slipped.
 */

/** A town an express calls at: a city or metropolis, or a capital or provincial seat. */
export function isExpressTown(s: Settlement | undefined): boolean {
  if (!s) return false;
  if (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial') return true;
  const band = resolveSettlementScaleBand(s.population, s.administrativeTier);
  return band === 'city' || band === 'metropolis';
}

/** A seat of government: a capital or provincial seat (the mails run between them: rule 2). */
export function isSeat(s: Settlement | undefined): boolean {
  return s?.administrativeTier === 'capital' || s?.administrativeTier === 'provincial';
}

/** Whether an express carries the mails (rule 2): both its ends are seats of government. */
export function carriesMails(x: Pick<RailService, 'stationIds'>, ctx: Pick<ServiceLevelContext, 'settlement'>): boolean {
  return x.stationIds.length >= 2 && isSeat(ctx.settlement(x.stationIds[0]!)) && isSeat(ctx.settlement(x.stationIds[x.stationIds.length - 1]!));
}

/** Minutes an express saves over the all-stations train by passing `skipped` stations (rule 2). */
export function expressMinutesSaved(skipped: number, params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return skipped * (params.dwellMinutes + params.stopPenaltyMinutes);
}

/** Passengers one carriage carries over the day (rules 2 and 3): seats x load factor. */
export function carriageLoad(params: RailEraParams = VICTORIAN_RAIL_PARAMS): number {
  return params.seatsPerCarriage * params.loadFactor;
}

/** Whether `run` is a run of `of`'s items, forwards or backwards. */
function isRunOf(run: readonly number[], of: readonly number[]): boolean {
  if (run.length === 0 || run.length > of.length) return false;
  for (const dir of [1, -1]) {
    for (let s = 0; s + run.length <= of.length; s++) {
      let ok = true;
      for (let k = 0; k < run.length && ok; k++) ok = of[s + k] === run[dir === 1 ? k : run.length - 1 - k];
      if (ok) return true;
    }
  }
  return false;
}

/** Whether service `s` folds into `p` (rule 1): its stretches are a run of `p`'s, or that and one stretch beyond. */
export function foldsInto(s: Pick<RailService, 'routeIds'>, p: Pick<RailService, 'routeIds'>): boolean {
  if (isRunOf(s.routeIds, p.routeIds)) return true;
  if (s.routeIds.length < 2) return false;
  return isRunOf(s.routeIds.slice(1), p.routeIds) || isRunOf(s.routeIds.slice(0, -1), p.routeIds);
}

/** Rule 1: services folded into the longer ones they are short workings of. Keeps the input order. */
export function foldShortWorkings(services: RailService[]): RailService[] {
  const order = services.map((_, i) => i).sort((a, b) => services[b]!.routeIds.length - services[a]!.routeIds.length || services[a]!.id - services[b]!.id);
  const drawn: number[] = [];
  for (const i of order) {
    const s = services[i]!;
    const parent = drawn.map((k) => services[k]!).find((p) => p.kind === s.kind && (p.pattern ?? 'stopping') === (s.pattern ?? 'stopping') && foldsInto(s, p));
    if (parent) {
      (parent.shortWorkings ??= []).push({ stationIds: [...s.stationIds], routeIds: [...s.routeIds], trainsPerDay: s.trainsPerDay });
      for (const sw of s.shortWorkings ?? []) parent.shortWorkings.push(sw);
    } else drawn.push(i);
  }
  return drawn.sort((a, b) => a - b).map((i) => services[i]!);
}

/** Rule 2: the expresses over the all-stations lines, ids after theirs. */
export function deriveExpresses(
  stopping: readonly RailService[],
  railRoutes: readonly Route[],
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext,
): RailService[] {
  const tracks = new Map<number, number>();
  for (const r of railRoutes) {
    if (r.medium !== 'rail' || r.fromSettlementId === r.toSettlementId) continue;
    for (const v of [r.fromSettlementId, r.toSettlementId]) tracks.set(v, (tracks.get(v) ?? 0) + 1);
  }
  /** The lines calling at each station (a line's short workings are the line). */
  const linesAt = new Map<number, Set<number>>();
  for (const sv of stopping) for (const v of [sv.stationIds, ...(sv.shortWorkings ?? []).map((w) => w.stationIds)].flat()) (linesAt.get(v) ?? linesAt.set(v, new Set()).get(v)!).add(sv.id);
  const isJunction = (v: number, line: number): boolean => (tracks.get(v) ?? 0) >= 3 && [...(linesAt.get(v) ?? [])].some((l) => l !== line);
  const town = (v: number): boolean => isExpressTown(ctx.settlement(v));

  let nextId = stopping.reduce((m, s) => Math.max(m, s.id), -1) + 1;
  const out: RailService[] = [];
  // Longest lines first, so an express over part of another's track folds into the longer.
  const order = [...stopping].sort((a, b) => b.routeIds.length - a.routeIds.length || a.id - b.id);
  for (const sv of order) {
    const st = sv.stationIds;
    let a = -1;
    let b = -1;
    for (let i = 0; i < st.length; i++) if (town(st[i]!)) (a < 0 ? (a = i) : 0), (b = i);
    if (a < 0 || b <= a) continue;
    const calls: number[] = [];
    for (let i = a; i <= b; i++) if (i === a || i === b || town(st[i]!) || isJunction(st[i]!, sv.id)) calls.push(st[i]!);
    const skipped = b - a + 1 - calls.length;
    if (skipped < params.expressMinSkippedStations || expressMinutesSaved(skipped, params) < params.expressMinMinutesSaved) continue;
    const x: RailService = { id: -1, stationIds: calls, routeIds: sv.routeIds.slice(a, b), kind: 'passenger', trainsPerDay: 0, pattern: 'express' };
    if (out.some((o) => isRunOf(x.routeIds, o.routeIds))) continue;
    if (!carriesMails(x, ctx) && params.expressDemandShare * busiestSectionPassengers(x, state, params, ctx) < carriageLoad(params)) continue;
    x.trainsPerDay = expressTrainsPerDay(x, state, params, ctx);
    out.push(x);
  }
  // Ids in the order of the lines they run over.
  out.sort((p, q) => p.routeIds[0]! - q.routeIds[0]! || p.stationIds[0]! - q.stationIds[0]!);
  for (const x of out) x.id = nextId++;
  return out;
}

/** Rule 3: through carriages recorded on the branches (all-stations lines' and expresses' trains a day already set). */
export function addThroughPortions(
  stopping: readonly RailService[],
  expresses: readonly RailService[],
  state: WorldState,
  params: RailEraParams = VICTORIAN_RAIL_PARAMS,
  ctx: ServiceLevelContext,
): void {
  const mains = [...expresses, ...stopping.filter((sv) => isMainLine(sv, state, ctx))];
  const load = carriageLoad(params);
  for (const br of stopping) {
    const portions: NonNullable<RailService['throughPortions']> = [];
    const n = br.stationIds.length;
    if (n < 2) continue;
    const brKm = kmAlong(br, ctx);
    for (const side of [0, 1] as const) {
      const j = side === 0 ? br.stationIds[0]! : br.stationIds[n - 1]!;
      const last = side === 0 ? br.routeIds[0]! : br.routeIds[br.routeIds.length - 1]!;
      const at = mains
        .filter((m) => m.id !== br.id && m.stationIds.includes(j) && !m.routeIds.includes(last))
        .sort((p, q) => Number(q.pattern === 'express') - Number(p.pattern === 'express') || q.trainsPerDay - p.trainsPerDay || p.id - q.id)[0];
      if (!at) continue;
      const mKm = kmAlong(at, ctx);
      const jm = at.stationIds.indexOf(j);
      const onMain = new Set(at.stationIds);
      let trips = 0;
      at.stationIds.forEach((t, i) => {
        if (i === jm || br.stationIds.includes(t) || !isExpressTown(ctx.settlement(t))) return;
        const pt = ctx.settlement(t)?.population ?? 0;
        br.stationIds.forEach((s, k) => {
          if (s === j || onMain.has(s)) return;
          const km = Math.abs(mKm[i]! - mKm[jm]!) + Math.abs(brKm[k]! - brKm[side === 0 ? 0 : n - 1]!);
          trips += gravityTripsPerDay(pt, ctx.settlement(s)?.population ?? 0, km, params);
        });
      });
      if (trips < load) continue;
      portions.push({ serviceId: at.id, junctionId: j, trainsPerDay: Math.min(at.trainsPerDay, br.trainsPerDay, Math.ceil(trips / load)) });
    }
    if (portions.length > 0) br.throughPortions = portions;
  }
}
