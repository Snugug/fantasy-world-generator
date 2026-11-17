import { TRADE_GOOD_SPECS, TRADE_GOODS } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/index.js';
import {
  computeBasePopulations,
  computeProductionAndDemand,
  DEFAULT_PROSPERITY,
  DEMAND_TONNES_PER_CAPITA,
  INPUT_TONNES_PER_OUTPUT,
  PROSPERITY_DEMAND_BASE,
  STAPLE_GOODS,
  TONNES_PER_WORKSHOP_WORKER,
  WORKSHOP_SHARE,
  type GoodTonnes,
} from '../src/economy-trade.js';

describe('production and demand', () => {
  const state = generateWorld({ worldSeed: 2026, template: 'continents' });
  const pop = computeBasePopulations(state);
  const goods = computeProductionAndDemand(state, pop, new Map(), new Map());
  const tropics = generateWorld({ worldSeed: 2026, template: 'continents', climateBand: 'tropical' });
  const tropicGoods = computeProductionAndDemand(tropics, computeBasePopulations(tropics), new Map(), new Map());

  it('base population stays inside the tier range', () => {
    const range = { capital: [22_000, 85_000], provincial: [8_000, 24_000], municipal: [2_200, 9_000], none: [250, 2_100] };
    for (const s of state.settlements) {
      const [lo, hi] = range[s.administrativeTier];
      expect(pop.get(s.id)).toBeGreaterThanOrEqual(lo);
      expect(pop.get(s.id)).toBeLessThanOrEqual(hi);
    }
  });
  it('surplusDeficit equals production minus demand for every good', () => {
    for (const g of goods.values())
      for (const good of TRADE_GOODS)
        expect(g.surplusDeficit[good] ?? 0).toBeCloseTo((g.production[good] ?? 0) - (g.demand[good] ?? 0), 6);
  });
  it('every one of the 16 goods is produced somewhere and demanded somewhere', () => {
    const all = [...goods.values(), ...tropicGoods.values()];
    for (const good of TRADE_GOODS) {
      expect(all.some((g) => (g.production[good] ?? 0) > 0), good).toBe(true);
      expect(all.some((g) => (g.demand[good] ?? 0) > 0), good).toBe(true);
    }
  });
  it('manufactured output never exceeds what its inputs allow', () => {
    const noInputs = computeProductionAndDemand(state, pop, new Map(), new Map([...pop.keys()].map((id) => [id, {}])));
    for (const g of noInputs.values()) expect(g.production.metalware ?? 0).toBe(0);
  });

  describe('manufacturing and demand details', () => {
    const town = state.settlements.find((s) => s.administrativeTier === 'provincial')!;
    const none = state.settlements.find((s) => s.administrativeTier === 'none')!;
    const one = (id: number, inputs: GoodTonnes) =>
      computeProductionAndDemand(state, pop, new Map(), new Map([[id, inputs]])).get(id)!;
    const capShare = (id: number) =>
      (pop.get(id)! * WORKSHOP_SHARE[state.settlements.find((s) => s.id === id)!.administrativeTier] * TONNES_PER_WORKSHOP_WORKER) / 7;

    it('output is positive and limited by the scarcest input', () => {
      const r = one(town.id, { ore: 1e9, timber: 30 });
      expect(r.production.metalware).toBeCloseTo(30 / INPUT_TONNES_PER_OUTPUT, 6);
      const rich = one(town.id, { ore: 1e9, timber: 1e9 });
      expect(rich.production.metalware).toBeCloseTo(capShare(town.id), 6);
    });
    it('consumed inputs are added to demand', () => {
      const r = one(town.id, { ore: 1e9, timber: 1e9 });
      const base = pop.get(town.id)! * DEMAND_TONNES_PER_CAPITA.ore * (PROSPERITY_DEMAND_BASE + DEFAULT_PROSPERITY);
      expect(r.demand.ore).toBeCloseTo(base + r.production.metalware! * INPUT_TONNES_PER_OUTPUT, 6);
    });
    it('pottery is limited by capacity only', () => {
      expect(one(town.id, {}).production.pottery).toBeCloseTo(capShare(town.id), 6);
    });
    it('none-tier settlements make no manufactured goods', () => {
      const r = one(none.id, { ore: 1e9, timber: 1e9, wool: 1e9 });
      for (const good of TRADE_GOODS)
        if (TRADE_GOOD_SPECS[good].category === 'manufactured') expect(r.production[good] ?? 0).toBe(0);
    });
    it('pinned settlements keep their population', () => {
      const s0 = state.settlements[0]!;
      const pinnedState = { ...state, settlements: state.settlements.map((s) => (s === s0 ? { ...s, pinned: true, population: 12_345 } : s)) };
      expect(computeBasePopulations(pinnedState).get(s0.id)).toBe(12_345);
    });
    it('prosperity scales only non-staple demand', () => {
      const hi = computeProductionAndDemand(state, pop, new Map([[town.id, 1]]), new Map()).get(town.id)!;
      const lo = computeProductionAndDemand(state, pop, new Map([[town.id, 0]]), new Map()).get(town.id)!;
      for (const good of TRADE_GOODS) {
        if (STAPLE_GOODS.has(good)) expect(hi.demand[good]).toBeCloseTo(lo.demand[good]!, 9);
        else expect(hi.demand[good]!).toBeGreaterThan(lo.demand[good]!);
      }
    });
  });
  it('is deterministic', () => {
    expect([...computeBasePopulations(state)]).toEqual([...pop]);
  });
});
