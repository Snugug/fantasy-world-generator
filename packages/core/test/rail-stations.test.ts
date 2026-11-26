// Claims come from the owner's station rulings (2026-11-25) and the two research reports
// (reports/Train frequency and platform need.md, reports/Railway station layout and freight.md),
// not from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import {
  planStation,
  platformFaces,
  stationBuildingSize,
  stretchCapacity,
  stretchIsSingleTrack,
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

  // Owner 2026-11-26: a freight branch's junction faces one way, so goods trains from the other
  // direction must run round at the station to take the branch engine first.
  it('a station whose goods go to a separate goods station has a run-round loop for its branch, though no train turns back', () => {
    const calls = [through(1, 9), through(2, 1, 'goods')];
    const overflowing = (P.maxYardSidings + 1) * P.goodsTonnesPerSiding;
    const bySidings = planStation(calls, overflowing);
    expect(bySidings.goods.kind).toBe('separate');
    expect(bySidings.runRound).toBe(true);
    expect(bySidings.runRoundFor).toEqual({ turnback: false, branch: true });
    const dock = planStation(calls, P.dockBranchMinSidings * P.goodsTonnesPerSiding, P, { quayDistanceM: P.dockBranchMinDistanceM });
    expect(dock.goods.separateReason).toBe('dock');
    expect(dock.runRoundFor.branch).toBe(true);
    // A yard beside the platforms is entered by reversing off the running line: no loop for it.
    const yard = planStation(calls, P.goodsTonnesPerSiding);
    expect(yard.goods.kind).toBe('yard');
    expect(yard.runRound).toBe(false);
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

  const tonnesFor = (sidings: number) => sidings * P.goodsTonnesPerSiding;

  it('goods needing more sidings than a yard beside the platforms holds go to a separate goods station', () => {
    const goods = planStation(calls, tonnesFor(P.maxYardSidings + 1)).goods;
    expect(goods.kind).toBe('separate');
    expect(goods.separateReason).toBe('sidings');
    expect(goods.reversingAccess).toBe(true);
  });

  it('goods a yard can hold go to a yard beside the passenger station, entered by reversing', () => {
    const goods = planStation(calls, tonnesFor(P.maxYardSidings)).goods;
    expect(goods.kind).toBe('yard');
    expect(goods.separateReason).toBe(null);
    expect(goods.reversingAccess).toBe(true);
  });

  it('a port whose quays lie away from the station has its goods station at the quays (dock branch), with a town yard of traffic', () => {
    const t = tonnesFor(P.dockBranchMinSidings);
    expect(planStation(calls, t, P, { quayDistanceM: P.dockBranchMinDistanceM }).goods.separateReason).toBe('dock');
    // Quays beside the station, a halt's traffic, or no harbour: a yard.
    expect(planStation(calls, t, P, { quayDistanceM: P.dockBranchMinDistanceM - 1 }).goods.kind).toBe('yard');
    expect(planStation(calls, tonnesFor(P.dockBranchMinSidings - 1), P, { quayDistanceM: 5000 }).goods.kind).toBe('yard');
    expect(planStation(calls, t, P, { quayDistanceM: null }).goods.kind).toBe('yard');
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
  // Owner 2026-11-25: platforms hold the longest train calling; main-line trains are longer than branch ones.
  const main = (c: StationCall): StationCall => ({ ...c, mainLine: true });
  it('platform length follows the longest train stopping: its carriages × carriage length, plus engine and margin', () => {
    const base = planStation([through(1, 9)], 0).platformLengthM;
    const longer = planStation([through(1, 9)], 0, { ...P, carriagesPerBranchTrain: P.carriagesPerBranchTrain + 2 }).platformLengthM;
    expect(longer - base).toBeCloseTo(2 * P.carriageLengthM, 6);
    const wider = planStation([through(1, 9)], 0, { ...P, platformMarginM: P.platformMarginM + 10 }).platformLengthM;
    expect(wider - base).toBeCloseTo(10, 6);
    expect(base).toBeGreaterThan(P.carriagesPerBranchTrain * P.carriageLengthM);
  });

  it('a main-line train stopping makes the platforms long enough for it; one passing through does not', () => {
    const branch = planStation([through(1, 4)], 0).platformLengthM;
    const withMain = planStation([through(1, 4), main(through(2, 9))], 0).platformLengthM;
    expect(withMain - branch).toBeCloseTo((P.carriagesPerMainTrain - P.carriagesPerBranchTrain) * P.carriageLengthM, 6);
    expect(planStation([through(1, 4), main(through(2, 1, 'passenger', false))], 0).platformLengthM).toBeCloseTo(branch, 6);
    expect(P.carriagesPerMainTrain).toBeGreaterThan(P.carriagesPerBranchTrain);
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

describe('holding points where trains share a stretch (rule 11)', () => {
  const stretch = (km: number, p: number, g: number, singleTrack = false) =>
    stretchCapacity({ lengthM: km * 1000, passengerTrainsPerDay: p, goodsTrainsPerDay: g, singleTrack });

  it('a Victorian main line (9 passenger and a pick-up goods a day over 90 km) needs no holding point', () => {
    const c = stretch(90, P.minPassengerTrainsMain, P.minGoodsTrains);
    expect(c.holdingPoints).toBe(0);
    expect(c.refugeLoopsAtEnds).toBe(0);
  });

  it('a long busy double-track stretch with goods and passenger trains gets refuge loops at its ends and holding points between', () => {
    const c = stretch(250, 18, 2);
    expect(c.utilisation).toBeGreaterThan(c.cap);
    expect(c.refugeLoopsAtEnds).toBeGreaterThanOrEqual(1);
    expect(c.holdingPoints).toBeGreaterThanOrEqual(1);
    expect(c.holdingAlongM.length).toBe(c.holdingPoints);
    for (const m of c.holdingAlongM) expect(m).toBeGreaterThan(0), expect(m).toBeLessThan(250_000);
  });

  it('holding cannot help where only one speed of train runs: the stretch is flagged, no refuge given', () => {
    const c = stretch(250, 120, 0);
    expect(c.overCapacity).toBe(true);
    expect(c.refugeLoopsAtEnds).toBe(0);
  });

  it('a single-track stretch long and busy enough gets passing loops; a short quiet one none', () => {
    expect(stretch(90, P.minPassengerTrainsBranch, P.minGoodsTrains, true).holdingPoints).toBeGreaterThanOrEqual(1);
    expect(stretch(5, P.minPassengerTrainsBranch, 0, true).holdingPoints).toBe(0);
  });

  it.each([
    ['double track, passenger', (n: number) => stretch(200, n, 2)],
    ['double track, goods', (n: number) => stretch(200, 9, n)],
    ['single track, passenger', (n: number) => stretch(60, n, 1, true)],
    ['single track, goods', (n: number) => stretch(60, 4, n, true)],
  ] as const)('more trains never give fewer holding points or refuge loops (%s)', (_, make) => {
    let lastHold = 0;
    let lastRefuge = 0;
    for (let n = 0; n <= 120; n++) {
      const c = make(n);
      expect(c.holdingPoints).toBeGreaterThanOrEqual(lastHold);
      expect(c.refugeLoopsAtEnds).toBeGreaterThanOrEqual(lastRefuge);
      lastHold = c.holdingPoints;
      lastRefuge = c.refugeLoopsAtEnds;
    }
  });

  it('refuge loops asked of a station appear in its plan per direction', () => {
    const plan = planStation([through(1, 9)], 0, P, { refugeLoops: { aToB: 1, bToA: 0 } });
    expect(plan.refugeLoops).toEqual({ aToB: 1, bToA: 0 });
    expect(planStation([through(1, 9)], 0).refugeLoops).toEqual({ aToB: 0, bToA: 0 });
  });
});

describe('the station building follows the plan (rule 12)', () => {
  it('grows with platform faces, never beyond the platforms or the deepest building', () => {
    let last = { lengthM: 0, depthM: 0, forecourtDepthM: 0 };
    for (let f = 1; f <= 40; f++) {
      const b = stationBuildingSize(f, 69);
      expect(b.lengthM).toBeGreaterThanOrEqual(last.lengthM);
      expect(b.depthM).toBeGreaterThanOrEqual(last.depthM);
      expect(b.forecourtDepthM).toBeGreaterThanOrEqual(last.forecourtDepthM);
      expect(b.lengthM).toBeLessThanOrEqual(69);
      expect(b.depthM).toBeLessThanOrEqual(P.buildingMaxDepthM);
      last = b;
    }
    expect(stationBuildingSize(4, 69).lengthM).toBeGreaterThan(stationBuildingSize(2, 69).lengthM);
  });

  it('runs at least its share of the platform, and a capital or provincial seat builds larger by its tier', () => {
    for (const L of [60, 100, 140]) {
      for (const f of [1, 2, 4]) {
        const plain = stationBuildingSize(f, L);
        expect(plain.lengthM).toBeGreaterThanOrEqual(Math.min(L, P.buildingPlatformShare * L) - 1e-9);
        const capital = stationBuildingSize(f, L, P, 'capital');
        const provincial = stationBuildingSize(f, L, P, 'provincial');
        expect(capital.lengthM).toBeLessThanOrEqual(L);
        expect(capital.lengthM).toBeCloseTo(Math.min(L, plain.lengthM * P.buildingTierScale.capital), 6);
        expect(capital.depthM).toBeCloseTo(plain.depthM * P.buildingTierScale.capital, 6);
        expect(provincial.lengthM).toBeGreaterThanOrEqual(plain.lengthM);
        expect(capital.lengthM).toBeGreaterThanOrEqual(provincial.lengthM);
      }
    }
  });

  it('faces count every platform track and bay; a terminus at least one', () => {
    const plan = planStation([through(1, 9), turnsBack(2, 4, 'b')], 0);
    expect(platformFaces(plan, false)).toBe(3);
    expect(platformFaces(planStation([turnsBack(1, 4, 'a')], 0), true)).toBeGreaterThanOrEqual(1);
  });
});

// Owner 2026-11-25: Victorian main lines double track, branches single with passing loops at stations;
// a branch needing more than maxPassingLoopsPerStretch loops is doubled (rule 13).
describe("single or double track by the line's class (rule 13)", () => {
  const t = (km: number, p: number, g: number) => ({ lengthM: km * 1000, passengerTrainsPerDay: p, goodsTrainsPerDay: g });
  it('a stretch any main-line service runs over is double, however quiet', () => {
    expect(stretchIsSingleTrack(t(5, 1, 0), true)).toBe(false);
  });
  it('a short quiet branch stretch is single', () => {
    expect(stretchIsSingleTrack(t(5, P.minPassengerTrainsBranch, P.minGoodsTrains), false)).toBe(true);
  });
  it('a branch stretch is single exactly while laid single it needs no more than maxPassingLoopsPerStretch loops', () => {
    for (let km = 5; km <= 200; km += 5) {
      for (const p of [1, 4, 9]) {
        const loops = stretchCapacity({ ...t(km, p, 1), singleTrack: true }).holdingPoints;
        expect(stretchIsSingleTrack(t(km, p, 1), false)).toBe(loops <= P.maxPassingLoopsPerStretch);
      }
    }
  });
});
