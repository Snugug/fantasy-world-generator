import { TRADE_GOODS } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { generateWorld } from '../src/index.js';
import { computeBasePopulations, computeProductionAndDemand } from '../src/economy-trade.js';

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
  it('is deterministic', () => {
    expect([...computeBasePopulations(state)]).toEqual([...pop]);
  });
});
