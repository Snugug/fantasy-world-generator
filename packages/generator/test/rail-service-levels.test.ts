import { describe, expect, it } from 'vitest';
import { VICTORIAN_RAIL_PARAMS, type AdministrativeTier, type RailService, type WorldState } from '@fantasy-maps/core';
import { BULK_EXPORT_GOODS } from '../src/bulk-exporters.js';
import { busiestSectionPassengers, isMainLine, passengersPerTrain, passengerTrainsPerDay } from '../src/rail-service-levels.js';
import { RAIL_WORLDS, railWorld } from './helpers/rail-worlds.js';

/**
 * Trains a day on each train service (reports/Train frequency and platform need.md; owner,
 * 2026-11-25: Victorian all-day service, the same both ways). The anchors are historical: the
 * Liverpool & Manchester carried about 610 passengers a day each way in 1831 (Liverpool ~165,000,
 * Manchester ~142,000, 50 km); Brighton–Shoreham ran 9 trains each way in 1844; the Dyke branch 4.
 */

const P = VICTORIAN_RAIL_PARAMS;
/** The era's values with the floors out of the way, to see the demand itself. */
const NO_FLOOR = { ...P, minPassengerTrainsMain: 1, minPassengerTrainsBranch: 1 };

interface Town {
  population: number;
  tier?: AdministrativeTier;
}

/** A world of towns on one line, `km` between consecutive ones, and the service calling at them all. */
function line(towns: Town[], km: number[]): { state: WorldState; service: RailService } {
  const settlements = towns.map((t, id) => ({
    id,
    population: t.population,
    administrativeTier: t.tier ?? 'municipal',
    economy: { surplusDeficit: {} },
  }));
  const routes = km.map((k, i) => ({ id: 100 + i, medium: 'rail', fromSettlementId: i, toSettlementId: i + 1, lengthMeters: k * 1000, coordinates: new Float32Array(0) }));
  const state = { settlements, routes, meta: { planetRadiusMeters: 6_371_000 } } as unknown as WorldState;
  return { state, service: { id: 0, stationIds: towns.map((_, i) => i), routeIds: routes.map((r) => r.id), kind: 'passenger', trainsPerDay: 0 } };
}

const pair = (a: number, b: number, km: number, params = P): number => {
  const { state, service } = line([{ population: a }, { population: b }], [km]);
  return passengerTrainsPerDay(service, state, params);
};

describe('passenger trains a day', () => {
  it('reproduces the Liverpool & Manchester: about 610 passengers a day each way, and the trains to carry them', () => {
    const { state, service } = line([{ population: 165_000 }, { population: 142_000 }], [50]);
    expect(busiestSectionPassengers(service, state)).toBeCloseTo(610, 0);
    expect(passengerTrainsPerDay(service, state, NO_FLOOR)).toBe(Math.ceil(610 / passengersPerTrain()));
  });

  it('runs about 9 a day each way between Brighton and Shoreham (1844), and 4 on a city branch out to a hamlet (the Dyke)', () => {
    const brightonShoreham = line([{ population: 55_000 }, { population: 3_000 }], [9.5]);
    expect(Math.abs(passengerTrainsPerDay(brightonShoreham.service, brightonShoreham.state) - 9)).toBeLessThanOrEqual(1);
    const dyke = line([{ population: 55_000 }, { population: 100, tier: 'none' }], [5.6]);
    expect(passengerTrainsPerDay(dyke.service, dyke.state)).toBe(P.minPassengerTrainsBranch);
  });

  const populations = [500, 2_000, 8_000, 30_000, 120_000, 500_000, 2_000_000, 8_000_000];
  const distances = [3, 8, 20, 50, 120, 300, 800];

  it.each(distances)('at %s km, a more populous pair never gets fewer trains', (km) => {
    for (const params of [P, NO_FLOOR]) {
      const trains = populations.map((p) => pair(p, p, km, params));
      for (let i = 1; i < trains.length; i++) expect(trains[i]!).toBeGreaterThanOrEqual(trains[i - 1]!);
    }
  });

  it.each(populations)('for two towns of %s, a longer distance never gives more trains', (p) => {
    for (const params of [P, NO_FLOOR]) {
      const trains = distances.map((km) => pair(p, p, km, params));
      for (let i = 1; i < trains.length; i++) expect(trains[i]!).toBeLessThanOrEqual(trains[i - 1]!);
    }
  });

  it('never runs fewer than the line\'s floor or more than the cap', () => {
    for (const a of populations) {
      for (const b of populations) {
        for (const km of distances) {
          const { state, service } = line([{ population: a }, { population: 1_000, tier: 'none' }, { population: b }], [km, km]);
          const n = passengerTrainsPerDay(service, state);
          expect(n).toBeGreaterThanOrEqual(isMainLine(service, state) ? P.minPassengerTrainsMain : P.minPassengerTrainsBranch);
          expect(n).toBeLessThanOrEqual(P.maxPassengerTrains);
        }
      }
    }
    // The cap is reached by great cities close together.
    expect(pair(8_000_000, 8_000_000, 3)).toBe(P.maxPassengerTrains);
  });
});

const names = Object.keys(RAIL_WORLDS);

describe('train services on the rail worlds', () => {
  it.each(names)('%s: every passenger service runs between its floor and the cap, as its stations alone give', (name) => {
    const w = railWorld(name);
    const bad: string[] = [];
    for (const sv of w.railServices ?? []) {
      if (sv.kind !== 'passenger') continue;
      // The floors are the all-stations line's (Brighton–Shoreham, the Dyke); an express (owner,
      // 2026-11-25) runs at least one train a day and at most its own cap.
      const express = sv.pattern === 'express';
      const floor = express ? 1 : isMainLine(sv, w) ? P.minPassengerTrainsMain : P.minPassengerTrainsBranch;
      const cap = express ? P.maxExpressTrains : P.maxPassengerTrains;
      if (!(sv.trainsPerDay >= floor && sv.trainsPerDay <= cap)) bad.push(`service ${sv.id}: ${sv.trainsPerDay} a day`);
      if (sv.trainsPerDay !== passengerTrainsPerDay(sv, w)) bad.push(`service ${sv.id}: ${sv.trainsPerDay} a day, its stations give ${passengerTrainsPerDay(sv, w)}`);
    }
    expect(bad).toEqual([]);
  });

  it.each(names)('%s: goods trains run where towns on the rail export bulk goods, over the rail, at least once a day', (name) => {
    const w = railWorld(name);
    const services = w.railServices ?? [];
    const rail = new Map(w.routes.filter((r) => r.medium === 'rail').map((r) => [r.id, r]));
    const stations = new Set([...rail.values()].flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
    const exports = w.settlements.some((s) => stations.has(s.id) && BULK_EXPORT_GOODS.some((g) => (s.economy.surplusDeficit[g] ?? 0) > 0));
    const goods = services.filter((sv) => sv.kind === 'goods');
    if (exports) expect(goods.length).toBeGreaterThan(0);
    expect(new Set(services.map((sv) => sv.id)).size).toBe(services.length);
    const bad: string[] = [];
    for (const sv of goods) {
      if (sv.trainsPerDay < P.minGoodsTrains) bad.push(`goods ${sv.id}: ${sv.trainsPerDay} a day`);
      if (sv.routeIds.length !== sv.stationIds.length - 1) bad.push(`goods ${sv.id}: ${sv.stationIds.length} stations, ${sv.routeIds.length} stretches`);
      sv.routeIds.forEach((id, k) => {
        const r = rail.get(id);
        const [a, b] = [sv.stationIds[k], sv.stationIds[k + 1]];
        if (!r) bad.push(`goods ${sv.id}: route ${id} is not rail`);
        else if (!((r.fromSettlementId === a && r.toSettlementId === b) || (r.fromSettlementId === b && r.toSettlementId === a))) bad.push(`goods ${sv.id}: route ${id} does not join ${a} and ${b}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it.each(names)('%s: every stretch a passenger train runs over has a goods train too (the pick-up goods)', (name) => {
    const w = railWorld(name);
    const services = w.railServices ?? [];
    const goodsOn = new Set(services.filter((sv) => sv.kind === 'goods').flatMap((sv) => sv.routeIds));
    const missing = services.filter((sv) => sv.kind === 'passenger').flatMap((sv) => sv.routeIds).filter((id) => !goodsOn.has(id));
    expect(missing).toEqual([]);
  });
});
