// Claims come from the owner's station rulings (2026-11-25) and the two research reports
// (reports/Train frequency and platform need.md, reports/Railway station layout and freight.md),
// not from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import { stationBuildingSize, stretchCapacity, stretchIsSingleTrack, VICTORIAN_RAIL_PARAMS } from '../src/index.js';

const P = VICTORIAN_RAIL_PARAMS;

// What a station is built with (planStation) is planned in Rust; its claims are in
// packages/worldgen/crate/worldgen/tests/station_plan_claims.rs and station_plan_goods_and_platform_claims.rs.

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
