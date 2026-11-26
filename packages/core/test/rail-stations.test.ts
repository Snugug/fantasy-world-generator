// Claims come from the owner's station rulings (2026-11-25) and the two research reports
// (reports/Train frequency and platform need.md, reports/Railway station layout and freight.md),
// not from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import {
  planStation,
  VICTORIAN_RAIL_PARAMS,
  type RailEraParams,
  type StationCall,
  type StationPlan,
} from '../src/index.js';

const P = VICTORIAN_RAIL_PARAMS;

function through(serviceId: number, trainsPerDay: number, kind: StationCall['kind'] = 'passenger', stops = true): StationCall {
  return { serviceId, kind, trainsPerDay, ends: ['a', 'b'], stops };
}

function turnsBack(serviceId: number, trainsPerDay: number, end: 'a' | 'b'): StationCall {
  return { serviceId, kind: 'passenger', trainsPerDay, ends: [end], stops: true };
}

/** Every track a station is built with: platform tracks both ways, bays, through tracks both ways. */
function totalTracks(plan: StationPlan): number {
  return (
    plan.platformTracks.aToB + plan.platformTracks.bToA + plan.bays.a + plan.bays.b + 2 * plan.throughTracks
  );
}

describe('platform tracks are per direction, not per service', () => {
  it.each([4, 5, 6, 7, 8, 9])(
    'one service at %i trains a day each way gets one platform track a direction, no through track, no bay (Victorian floor decides)',
    (n) => {
      const plan = planStation([through(1, n)], 0);
      expect(plan.platformTracks).toEqual({ aToB: 1, bToA: 1 });
      expect(plan.throughTracks).toBe(0);
      expect(plan.bays).toEqual({ a: 0, b: 0 });
    },
  );

  it('two services through the same station on the same track still share one platform track a direction (refutes "one per line")', () => {
    const plan = planStation([through(1, P.minPassengerTrainsMain), through(2, P.minPassengerTrainsMain)], 0);
    expect(plan.platformTracks).toEqual({ aToB: 1, bToA: 1 });
    expect(plan.throughTracks).toBe(0);
  });

  it('many stopping trains and no non-stopping ones never get a through track, however busy (through tracks are not by size)', () => {
    const calls = Array.from({ length: 12 }, (_, i) => through(i, P.maxPassengerTrains));
    expect(planStation(calls, 0).throughTracks).toBe(0);
  });
});

describe('trains that turn back', () => {
  it('a service terminating at a through station gets a bay at the end it comes in by, and the engine can run round', () => {
    const plan = planStation([through(1, P.minPassengerTrainsMain), turnsBack(2, P.minPassengerTrainsBranch, 'b')], 0);
    expect(plan.bays).toEqual({ a: 0, b: 1 });
    expect(plan.platformTracks).toEqual({ aToB: 1, bToA: 1 });
    expect(plan.runRound).toBe(true);
  });

  it('a terminus (nothing runs through) is all dead-end faces with a run-round loop and no through tracks', () => {
    const plan = planStation([turnsBack(1, P.minPassengerTrainsMain, 'a')], 0);
    expect(plan.platformTracks).toEqual({ aToB: 0, bToA: 0 });
    expect(plan.bays.a).toBeGreaterThanOrEqual(1);
    expect(plan.throughTracks).toBe(0);
    expect(plan.runRound).toBe(true);
  });

  it('a station where no train turns back needs no run-round loop', () => {
    expect(planStation([through(1, 9), through(2, 4)], 0).runRound).toBe(false);
  });
});

describe('through tracks are for non-stopping trains passing stopping ones', () => {
  const frequentStoppers = Array.from({ length: 4 }, (_, i) => through(i, P.maxPassengerTrains));

  it('non-stopping goods trains beside frequent stopping trains get one through track', () => {
    const plan = planStation([...frequentStoppers, through(10, 30, 'goods', false)], 0);
    expect(plan.throughTracks).toBe(1);
  });

  it.each([30, 100, 500])('never more than one through track a direction (%i non-stopping goods a day)', (n) => {
    expect(planStation([...frequentStoppers, through(10, n, 'goods', false)], 0).throughTracks).toBeLessThanOrEqual(1);
  });

  it('a non-stopping goods train at a Victorian country station needs no through track', () => {
    const plan = planStation([through(1, P.minPassengerTrainsBranch), through(2, P.minGoodsTrains, 'goods', false)], 0);
    expect(plan.throughTracks).toBe(0);
  });
});

describe('track counts move the right way with traffic and the cap', () => {
  const scenarios: Array<[string, (n: number) => StationCall[]]> = [
    ['one through service', (n) => [through(1, n)]],
    ['three through services', (n) => [through(1, n), through(2, n), through(3, n)]],
    ['stoppers with passing goods', (n) => [through(1, n), through(2, n), through(3, n, 'goods', false)]],
    ['through and terminating', (n) => [through(1, n), turnsBack(2, n, 'a'), turnsBack(3, n, 'b')]],
    ['terminus', (n) => [turnsBack(1, n, 'a'), turnsBack(2, n, 'a')]],
  ];

  it.each(scenarios)('more trains never give fewer tracks (%s)', (_, make) => {
    let last = 0;
    for (let n = 1; n <= 400; n += 1) {
      const tracks = totalTracks(planStation(make(n), 0));
      expect(tracks).toBeGreaterThanOrEqual(last);
      last = tracks;
    }
  });

  it.each(scenarios)('doubling the utilisation cap never gives more tracks (%s)', (_, make) => {
    const loose: RailEraParams = { ...P, utilisationCap: P.utilisationCap * 2 };
    for (let n = 1; n <= 400; n += 7) {
      expect(totalTracks(planStation(make(n), 0, loose))).toBeLessThanOrEqual(totalTracks(planStation(make(n), 0)));
    }
  });
});

describe('goods facilities', () => {
  const calls = [through(1, 9), through(2, 1, 'goods')];

  it('at or above the separate-goods-station threshold the goods go to a separate goods station', () => {
    expect(planStation(calls, P.separateGoodsStationTonnesPerDay).goods.kind).toBe('separate');
  });

  it('below the threshold the goods go to a yard beside the passenger station, entered by reversing', () => {
    const goods = planStation(calls, P.separateGoodsStationTonnesPerDay * 0.5).goods;
    expect(goods.kind).toBe('yard');
    expect(goods.reversingAccess).toBe(true);
  });

  it('a station with no goods traffic and no goods train stopping has no goods facilities', () => {
    expect(planStation([through(1, 9), through(2, 1, 'goods', false)], 0).goods.kind).toBe('none');
  });

  it('sidings never shrink as tonnes grow, and grow from the first siding to many', () => {
    let last = 0;
    for (let t = 1; t <= 3000; t += 10) {
      const sidings = planStation(calls, t).goods.sidings;
      expect(sidings).toBeGreaterThanOrEqual(last);
      last = sidings;
    }
    expect(planStation(calls, 3000).goods.sidings).toBeGreaterThan(planStation(calls, 1).goods.sidings);
  });
});

describe('geometry and the unused station', () => {
  it('platform length follows the train-length params: carriages × carriage length, plus engine and margin', () => {
    const base = planStation([through(1, 9)], 0).platformLengthM;
    const longer = planStation([through(1, 9)], 0, { ...P, carriagesPerTrain: P.carriagesPerTrain + 2 }).platformLengthM;
    expect(longer - base).toBeCloseTo(2 * P.carriageLengthM, 6);
    const wider = planStation([through(1, 9)], 0, { ...P, platformMarginM: P.platformMarginM + 10 }).platformLengthM;
    expect(wider - base).toBeCloseTo(10, 6);
    expect(base).toBeGreaterThan(P.carriagesPerTrain * P.carriageLengthM);
  });

  it('one platform track a direction is served by side platforms; two in a direction by islands', () => {
    expect(planStation([through(1, 9)], 0).island).toBe(false);
    const busy = Array.from({ length: 12 }, (_, i) => through(i, P.maxPassengerTrains));
    const plan = planStation(busy, 0);
    expect(plan.platformTracks.aToB).toBeGreaterThanOrEqual(2);
    expect(plan.island).toBe(true);
  });

  it('a station no train uses is a halt: one platform track a direction and nothing else', () => {
    const plan = planStation([], 0);
    expect(plan.platformTracks).toEqual({ aToB: 1, bToA: 1 });
    expect(plan.bays).toEqual({ a: 0, b: 0 });
    expect(plan.throughTracks).toBe(0);
    expect(plan.runRound).toBe(false);
    expect(plan.goods.kind).toBe('none');
  });
});
