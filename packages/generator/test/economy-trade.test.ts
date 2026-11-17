import { TRADE_GOOD_SPECS, TRADE_GOODS, type AdministrativeTier } from '@fantasy-maps/core';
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
  assignTraffic,
  buildDemand,
  settlementCostMatrix,
  BORDER_CAPITAL_TONNES_PER_CAPITA,
  MARKET_TONNES_PER_CAPITA,
  STATE_TIER_MULT,
  STATE_TONNES_PER_CAPITA,
  type DemandPair,
  type EconSettlement,
  type GoodTonnes,
  type TransportEdge,
  type TransportGraph,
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

function g(nodes: number, edges: Omit<TransportEdge, 'id'>[]): TransportGraph {
  const nodeOfSettlement = new Map<number, number>();
  for (let i = 0; i < nodes; i++) nodeOfSettlement.set(i + 1, i);
  return { nodeCount: nodes, edges: edges.map((e, id) => ({ ...e, id })), nodeOfSettlement };
}

function econ(
  id: number,
  surplus: GoodTonnes,
  tier: AdministrativeTier = 'none',
  population = 1000,
  polityId = 1,
): EconSettlement {
  return { id, polityId, tier, population, goods: { production: {}, demand: {}, surplusDeficit: surplus } };
}

describe('transport graph, demand and traffic', () => {
  it('bulk goods between two ports go by sea, not the coast trail', () => {
    const graph = g(2, [
      { a: 0, b: 1, lengthKm: 200, mode: 'trail' },
      { a: 0, b: 1, lengthKm: 200, mode: 'sea' },
    ]);
    const pairs: DemandPair[] = [{ fromId: 1, toId: 2, tonnes: 1000, cls: 'goods', good: 'grain' }];
    const r = assignTraffic(graph, pairs);
    expect(r.edgeTraffic[0]!.goods).toBe(0);
    expect(r.edgeTraffic[1]!.goods).toBe(1000);
    expect(settlementCostMatrix(graph, [1, 2])[0]![1]).toBeCloseTo(16, 6);
  });
  it('charges a transfer when changing between land and water', () => {
    const graph = g(3, [
      { a: 0, b: 1, lengthKm: 10, mode: 'trail' },
      { a: 1, b: 2, lengthKm: 100, mode: 'sea' },
    ]);
    const m = settlementCostMatrix(graph, [1, 2, 3]);
    expect(m[0]![2]).toBeCloseTo(10 * 1 + 40 + 100 * 0.08, 6);
    expect(m[0]![2]).toBeCloseTo(m[2]![0]!, 6);
  });
  it('ships a good cheapest-first and never beyond its reach', () => {
    const s = [econ(1, { grain: +500 }), econ(2, { grain: -300 }), econ(3, { grain: -300 })];
    const cost = (a: number, b: number) => (a === 1 && b === 2 ? 50 : a === 1 && b === 3 ? 400 : Infinity);
    const goods = buildDemand(s, cost, []).filter((p) => p.cls === 'goods');
    expect(goods).toEqual([{ fromId: 1, toId: 2, tonnes: 300, cls: 'goods', good: 'grain' }]);
  });
  it('world shipments of a good never exceed world surplus or deficit', () => {
    const state = generateWorld({ worldSeed: 2026, template: 'continents' });
    const goods = computeProductionAndDemand(state, computeBasePopulations(state), new Map(), new Map());
    const settlements = state.settlements.map((s) =>
      econ(s.id, goods.get(s.id)!.surplusDeficit, s.administrativeTier, s.population),
    );
    const pos = new Map(state.settlements.map((s, i) => [s.id, i]));
    const cost = (a: number, b: number) => Math.abs(pos.get(a)! - pos.get(b)!) * 5;
    const pairs = buildDemand(settlements, cost, []).filter((p) => p.cls === 'goods');
    expect(pairs.length).toBeGreaterThan(0);
    for (const good of TRADE_GOODS) {
      const shipped = pairs.filter((p) => p.good === good).reduce((n, p) => n + p.tonnes, 0);
      let surplus = 0;
      let deficit = 0;
      for (const sg of goods.values()) {
        const v = sg.surplusDeficit[good] ?? 0;
        if (v > 0) surplus += v;
        else deficit -= v;
      }
      expect(shipped).toBeLessThanOrEqual(surplus + 1e-6);
      expect(shipped).toBeLessThanOrEqual(deficit + 1e-6);
    }
    for (const p of pairs) expect(cost(p.fromId, p.toId)).toBeLessThanOrEqual(
      { bulk: 150, medium: 500, high: 2500 }[TRADE_GOOD_SPECS[p.good!].valueToWeight],
    );
  });
  it('skips unreachable settlements without NaN', () => {
    const graph = g(2, []);
    const m = settlementCostMatrix(graph, [1, 2]);
    expect(m[0]![1]).toBe(Infinity);
    expect(m[0]![0]).toBe(0);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 2, tonnes: 50, cls: 'goods', good: 'grain' }]);
    expect(r.throughput.get(1) ?? 0).toBe(0);
    expect(r.throughput.get(2) ?? 0).toBe(0);
    expect(r.arrivals.size).toBe(0);
  });
  it('a mode change at a settlement counts double in its throughput', () => {
    const graph = g(3, [
      { a: 0, b: 1, lengthKm: 10, mode: 'trail' },
      { a: 1, b: 2, lengthKm: 100, mode: 'sea' },
    ]);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 3, tonnes: 100, cls: 'market' }]);
    expect(r.throughput.get(2)).toBe(200);
    expect(r.throughput.get(1)).toBe(100);
    expect(r.throughput.get(3)).toBe(100);
    expect(r.edgeTraffic[0]!.market).toBe(100);
    expect(r.edgeTraffic[1]!.market).toBe(100);
  });
  it('passing through without a mode change counts a quarter', () => {
    const graph = g(3, [
      { a: 0, b: 1, lengthKm: 10, mode: 'trail' },
      { a: 1, b: 2, lengthKm: 10, mode: 'trail' },
    ]);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 3, tonnes: 100, cls: 'state' }]);
    expect(r.throughput.get(2)).toBe(25);
    expect(r.edgeTraffic[0]!.state).toBe(100);
  });
  it('records arrivals for goods pairs only, keyed by destination', () => {
    const graph = g(2, [{ a: 0, b: 1, lengthKm: 10, mode: 'trail' }]);
    const r = assignTraffic(graph, [
      { fromId: 1, toId: 2, tonnes: 30, cls: 'goods', good: 'grain' },
      { fromId: 1, toId: 2, tonnes: 20, cls: 'goods', good: 'grain' },
      { fromId: 1, toId: 2, tonnes: 99, cls: 'market' },
    ]);
    expect(r.arrivals.get(2)).toEqual({ grain: 50 });
    expect(r.arrivals.has(1)).toBe(false);
  });
  it('builds market, state and border demand with the documented tonnages', () => {
    const s = [
      econ(1, {}, 'capital', 40_000, 1),
      econ(2, {}, 'provincial', 10_000, 1),
      econ(3, {}, 'municipal', 4_000, 1),
      econ(4, {}, 'none', 500, 1),
      econ(5, {}, 'capital', 30_000, 2),
    ];
    const cost = (a: number, b: number) => Math.abs(a - b) * 10;
    const d = buildDemand(s, cost, [[1, 5]]);
    expect(d.filter((p) => p.cls === 'market')).toEqual([
      { fromId: 3, toId: 2, tonnes: MARKET_TONNES_PER_CAPITA * 4_000, cls: 'market' },
      { fromId: 4, toId: 3, tonnes: MARKET_TONNES_PER_CAPITA * 500, cls: 'market' },
    ]);
    const state = d.filter((p) => p.cls === 'state');
    expect(state).toContainEqual({ fromId: 2, toId: 1, tonnes: STATE_TONNES_PER_CAPITA * STATE_TIER_MULT.provincial * 10_000, cls: 'state' });
    expect(state).toContainEqual({ fromId: 4, toId: 1, tonnes: STATE_TONNES_PER_CAPITA * STATE_TIER_MULT.none * 500, cls: 'state' });
    expect(state).toContainEqual({ fromId: 1, toId: 5, tonnes: BORDER_CAPITAL_TONNES_PER_CAPITA * 30_000, cls: 'state' });
    expect(state.some((p) => p.fromId === 1 && p.toId !== 5)).toBe(false);
    expect(state.some((p) => p.fromId === 5 && p.toId !== 1)).toBe(false);
  });
  it('market pairing skips unreachable partners', () => {
    const s = [econ(1, {}, 'provincial', 10_000), econ(2, {}, 'provincial', 10_000), econ(3, {}, 'none', 500)];
    const cost = (a: number, b: number) => (a === 3 && b === 2 ? 70 : Number.POSITIVE_INFINITY);
    const m = buildDemand(s, cost, []).filter((p) => p.cls === 'market');
    expect(m).toEqual([{ fromId: 3, toId: 2, tonnes: MARKET_TONNES_PER_CAPITA * 500, cls: 'market' }]);
  });
});
