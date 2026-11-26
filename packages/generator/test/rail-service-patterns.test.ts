import { describe, expect, it } from 'vitest';
import { resolveSettlementScaleBand, VICTORIAN_RAIL_PARAMS, type AdministrativeTier, type RailService, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { deriveRailServices } from '../src/rail-services.js';
import { gravityTripsPerDay, withServiceLevels } from '../src/rail-service-levels.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { railOf } from './helpers/rail-geometry.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * Victorian stopping patterns (research_notes/Victorian train service patterns/service_patterns.md;
 * owner, 2026-11-25: follow the era with clear, generative rules and reasons for each type of train).
 *  - Rule 1: a short working (a run of a line's stations, or that and one station beyond its end) is
 *    trains of the line, not a line of its own (L&B 1838, the Wolverton train), passenger and goods.
 *  - Rule 2: an express calls only at its ends, express towns (cities, metropolises, capitals,
 *    provincial seats) and junctions, passes at least `expressMinSkippedStations` stations, saves at
 *    least `expressMinMinutesSaved`; the all-stations trains keep at least the 1844 Act's one a day.
 *  - Rule 3: through carriages onto a branch where the main line's express towns and the branch's
 *    stations exchange at least a carriage-load a day.
 * The values below are those rules, not read off the code.
 */

const P = VICTORIAN_RAIL_PARAMS;
const names = Object.keys(RAIL_WORLDS);
const nameOf = (w: WorldState, id: number): string => w.settlements.find((s) => s.id === id)?.name ?? String(id);
const describeSv = (w: WorldState, sv: Pick<RailService, 'stationIds'>): string => sv.stationIds.map((id) => nameOf(w, id)).join('–');

const expressTown = (s: Settlement | undefined): boolean => {
  if (!s) return false;
  if (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial') return true;
  const band = resolveSettlementScaleBand(s.population, s.administrativeTier);
  return band === 'city' || band === 'metropolis';
};

/** Whether `run` lies along `of`, one after another, either way round. */
function runOf(run: readonly number[], of: readonly number[]): boolean {
  const fwd = `,${of.join(',')},`;
  return run.length > 0 && (fwd.includes(`,${run.join(',')},`) || fwd.includes(`,${[...run].reverse().join(',')},`));
}

/** The stations a service runs through, in order, from its first along its routes. */
function stationsAlong(w: WorldState, sv: Pick<RailService, 'stationIds' | 'routeIds'>): number[] {
  const routes = new Map(w.routes.map((r) => [r.id, r]));
  const out = [sv.stationIds[0]!];
  for (const id of sv.routeIds) {
    const r = routes.get(id)!;
    const at = out[out.length - 1]!;
    out.push(r.fromSettlementId === at ? r.toSettlementId : r.fromSettlementId);
  }
  return out;
}

const stopping = (w: WorldState): RailService[] => (w.railServices ?? []).filter((sv) => sv.pattern !== 'express');
const expresses = (w: WorldState): RailService[] => (w.railServices ?? []).filter((sv) => sv.pattern === 'express');

describe('stopping patterns on the rail worlds', () => {
  it.each(names)('%s: no drawn line is another of its kind, a run of its stations, or that but for one station at an end', (name) => {
    const w = railWorld(name);
    const lines = stopping(w);
    const bad: string[] = [];
    for (const a of lines)
      for (const b of lines) {
        if (a === b || a.kind !== b.kind || b.routeIds.length > a.routeIds.length || (b.routeIds.length === a.routeIds.length && b.id < a.id)) continue;
        const r = b.routeIds;
        const oneEnd = r.length >= 2 && (runOf(r.slice(1), a.routeIds) || runOf(r.slice(0, -1), a.routeIds));
        if (runOf(r, a.routeIds) || oneEnd) bad.push(`${b.kind} ${describeSv(w, b)} beside ${describeSv(w, a)}`);
      }
    expect(bad).toEqual([]);
  });

  it.each(names)('%s: every express calls only at its ends, express towns and junctions, and is worth running', (name) => {
    const w = railWorld(name);
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const tracks = new Map<number, number>();
    for (const r of railOf(w)) for (const v of [r.fromSettlementId, r.toSettlementId]) tracks.set(v, (tracks.get(v) ?? 0) + 1);
    const lines = stopping(w).filter((sv) => sv.kind === 'passenger');
    const stoppingOn = new Set(lines.flatMap((sv) => sv.routeIds));
    const bad: string[] = [];
    for (const x of expresses(w)) {
      const along = stationsAlong(w, x);
      const label = describeSv(w, x);
      if (x.kind !== 'passenger') bad.push(`${label}: an express of ${x.kind}`);
      // Its calls are stations along its routes, in order, the first and last its ends.
      let k = 0;
      for (const v of along) if (v === x.stationIds[k]) k++;
      if (k !== x.stationIds.length || along[0] !== x.stationIds[0] || along[along.length - 1] !== x.stationIds[x.stationIds.length - 1]) bad.push(`${label}: calls are not its stations in order`);
      if (!expressTown(byId.get(x.stationIds[0]!)) || !expressTown(byId.get(x.stationIds[x.stationIds.length - 1]!))) bad.push(`${label}: an end is no express town`);
      for (const v of x.stationIds.slice(1, -1)) {
        const junction = (tracks.get(v) ?? 0) >= 3 && lines.some((sv) => [sv.stationIds, ...(sv.shortWorkings ?? []).map((s) => s.stationIds)].flat().includes(v) && !sv.routeIds.every((r) => x.routeIds.includes(r)));
        if (!expressTown(byId.get(v)) && !junction) bad.push(`${label}: calls at ${nameOf(w, v)}, neither an express town nor a junction`);
      }
      const skipped = along.length - x.stationIds.length;
      if (skipped < P.expressMinSkippedStations) bad.push(`${label}: passes only ${skipped}`);
      if (skipped * (P.dwellMinutes + P.stopPenaltyMinutes) < P.expressMinMinutesSaved) bad.push(`${label}: saves under ${P.expressMinMinutesSaved} min`);
      for (const r of x.routeIds) if (!stoppingOn.has(r)) bad.push(`${label}: no all-stations train over route ${r}`);
    }
    expect(bad).toEqual([]);
  });

  it.each(names)('%s: every all-stations line runs at least the 1844 Act train a day each way', (name) => {
    const w = railWorld(name);
    const bad = stopping(w)
      .filter((sv) => sv.kind === 'passenger' && sv.trainsPerDay < P.minStoppingTrains)
      .map((sv) => `${describeSv(w, sv)}: ${sv.trainsPerDay}`);
    expect(bad).toEqual([]);
  });

  it.each(names)('%s: the same world gives the same services', (name) => {
    const w = railWorld(name);
    const rail = railOf(w);
    const ports = new Set<number>();
    for (const r of w.routes) if (r.medium === 'sea' || r.medium === 'river') ports.add(r.fromSettlementId), ports.add(r.toSettlementId);
    const bulk = bulkExporterIds(w, computeDryLandComponents(w));
    const again = withServiceLevels(w, deriveRailServices(w, rail, ports), rail, ports, bulk);
    expect(again).toEqual(w.railServices);
  });

  it.each(names)('%s: through carriages run onto a branch exactly where a main line meets it and their trips fill a carriage', (name) => {
    const w = railWorld(name);
    const all = w.railServices ?? [];
    const bad: string[] = [];
    for (const br of stopping(w).filter((sv) => sv.kind === 'passenger')) {
      for (const tp of br.throughPortions ?? []) {
        const main = all.find((sv) => sv.id === tp.serviceId);
        const ends = [br.stationIds[0], br.stationIds[br.stationIds.length - 1]];
        if (!main || !ends.includes(tp.junctionId) || !main.stationIds.includes(tp.junctionId)) bad.push(`${describeSv(w, br)}: portion at ${nameOf(w, tp.junctionId)} not at a junction of the main line`);
        if (!(tp.trainsPerDay >= 1 && tp.trainsPerDay <= Math.min(br.trainsPerDay, main?.trainsPerDay ?? 0))) bad.push(`${describeSv(w, br)}: ${tp.trainsPerDay} portions a day`);
      }
    }
    expect(bad).toEqual([]);
  });
});

// ---- The rules on small made-up lines.

interface Town {
  population: number;
  tier?: AdministrativeTier;
}

/** Towns on a straight line west to east, `km` apart, with a rail stretch between each two, and the all-stations line over them. */
function world(
  towns: Town[],
  km: number,
  extra: Array<{ from: number; to: number; km: number }> = [],
  /** The stretches, where not each town to the next. */
  pairs: Array<[number, number]> = towns.slice(1).map((_, i) => [i, i + 1]),
): { state: WorldState; rail: Route[]; line: RailService } {
  const settlements = towns.map((t, id) => ({ id, name: `T${id}`, population: t.population, administrativeTier: t.tier ?? 'municipal', economy: { surplusDeficit: {} }, lon: id, lat: 0 }));
  const rail = [
    ...pairs.map(([from, to]) => ({ from, to, km })),
    ...extra,
  ].map((e, i) => ({ id: 100 + i, medium: 'rail', fromSettlementId: e.from, toSettlementId: e.to, lengthMeters: e.km * 1000, coordinates: new Float32Array(8) })) as unknown as Route[];
  const state = { settlements, routes: rail, meta: { planetRadiusMeters: 6_371_000 } } as unknown as WorldState;
  const line: RailService = { id: 0, stationIds: towns.map((_, i) => i), routeIds: rail.slice(0, towns.length - 1).map((r) => r.id), kind: 'passenger', trainsPerDay: 0 };
  return { state, rail, line };
}

const village: Town = { population: 400, tier: 'none' };

describe('stopping patterns on made-up lines', () => {
  it('runs a mail express between two seats past four villages, calling at neither', () => {
    const { state, rail, line } = world([{ population: 40_000, tier: 'capital' }, village, village, village, village, { population: 30_000, tier: 'provincial' }], 20);
    const out = withServiceLevels(state, [line], rail, new Set(), new Set());
    const x = out.filter((sv) => sv.pattern === 'express');
    expect(x.map((sv) => sv.stationIds)).toEqual([[0, 5]]);
    expect(x[0]!.routeIds).toEqual(line.routeIds);
    expect(x[0]!.trainsPerDay).toBeGreaterThanOrEqual(1);
    const all = out.find((sv) => sv.id === 0)!;
    expect(all.trainsPerDay).toBeGreaterThanOrEqual(Math.max(P.minStoppingTrains, P.minPassengerTrainsMain));
  });

  it('runs no express where it would pass fewer than the minimum of stations', () => {
    const { state, rail, line } = world([{ population: 40_000, tier: 'capital' }, village, village, { population: 30_000, tier: 'provincial' }], 20);
    const out = withServiceLevels(state, [line], rail, new Set(), new Set());
    expect(out.filter((sv) => sv.pattern === 'express')).toEqual([]);
  });

  it('runs no express where the stops it saves cost less than the minimum of minutes', () => {
    const { state, rail, line } = world([{ population: 40_000, tier: 'capital' }, village, village, village, village, { population: 30_000, tier: 'provincial' }], 20);
    const out = withServiceLevels(state, [line], rail, new Set(), new Set(), { ...P, expressMinMinutesSaved: 4 * (P.dwellMinutes + P.stopPenaltyMinutes) + 0.1 });
    expect(out.filter((sv) => sv.pattern === 'express')).toEqual([]);
  });

  it('folds a line that is a run of another, and one that runs a station beyond it, into it', () => {
    const towns: Town[] = Array.from({ length: 7 }, () => ({ population: 5_000 }));
    const { state, rail, line } = world(towns, 30, [{ from: 2, to: 6, km: 30 }]);
    const long: RailService = { ...line, stationIds: [0, 1, 2, 3, 4, 5], routeIds: line.routeIds.slice(0, 5) };
    const part: RailService = { ...line, id: 1, stationIds: [1, 2, 3], routeIds: line.routeIds.slice(1, 3) };
    const beyond: RailService = { ...line, id: 2, stationIds: [6, 2, 3, 4], routeIds: [rail[6]!.id, ...line.routeIds.slice(2, 4)] };
    const out = withServiceLevels(state, [long, part, beyond], rail, new Set(), new Set()).filter((sv) => sv.kind === 'passenger' && sv.pattern !== 'express');
    expect(out.map((sv) => sv.id)).toEqual([0]);
    expect(out[0]!.shortWorkings!.map((s) => s.stationIds)).toEqual([[6, 2, 3, 4], [1, 2, 3]]);
  });

  it('runs through carriages onto a branch exactly when its trips with the main line fill a carriage', () => {
    // A main line of three cities 0–1–2, a branch 1–3–4 of two towns off its middle, 25 km a stretch.
    for (const pop of [50, 20_000]) {
      const towns: Town[] = [{ population: 400_000, tier: 'capital' }, { population: 200_000, tier: 'provincial' }, { population: 300_000, tier: 'provincial' }, { population: pop }, { population: pop }];
      const { state, rail } = world(towns, 25, [], [[0, 1], [1, 2], [1, 3], [3, 4]]);
      const main: RailService = { id: 0, stationIds: [0, 1, 2], routeIds: [rail[0]!.id, rail[1]!.id], kind: 'passenger', trainsPerDay: 0 };
      const branch: RailService = { id: 1, stationIds: [1, 3, 4], routeIds: [rail[2]!.id, rail[3]!.id], kind: 'passenger', trainsPerDay: 0 };
      const out = withServiceLevels(state, [main, branch], rail, new Set(), new Set());
      const br = out.find((sv) => sv.id === 1)!;
      let trips = 0;
      for (const t of [0, 2]) for (const [b, km] of [[3, 25], [4, 50]] as const) trips += gravityTripsPerDay(towns[t]!.population, pop, 25 + km);
      const fills = trips >= P.seatsPerCarriage * P.loadFactor;
      expect(br.throughPortions?.map((tp) => tp.junctionId) ?? []).toEqual(fills ? [1] : []);
    }
  });
});
