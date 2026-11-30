import {
  DEFAULT_TRANSPORT_TECH,
  MANUFACTURED_TRADE_GOODS,
  TRADE_GOOD_SPECS,
  TRADE_GOODS,
  createEmptyWorldCells,
  createWorldMeta,
  type AdministrativeTier,
  type InstitutionKind,
  type Settlement,
  type WorldGenerationOverrides,
  type WorldState,
} from '@fantasy-maps/core';
import { describe, expect, it, vi } from 'vitest';
import {
  buildMesh,
  cloneBuiltInNamebases,
  generateBiomes,
  generateClimateAndHydrology,
  generateSettlementsAndPolities,
  generateTopology,
  generateWorld,
  rebuildTransportNetworks,
  synthesizeSettlementOntologies,
} from '../src/index.js';
import { getRoadEconomy } from '../src/land-routes.js';
import { railWorld, SMALL_RAIL_WORLD_OPTIONS, smallRailWorld } from './helpers/rail-worlds.js';
import {
  GOOD_VALUE,
  PROSPERITY_MAX,
  PROSPERITY_MIN,
  TRADE_MARGIN,
  incomePerHead,
  prosperityFromIncome,
} from '../src/road-economy.js';
import {
  CAPITAL_PROSPERITY_BONUS,
  CARAVANSERAI_MIN_THROUGHPUT,
  CUSTOMS_HOUSE_MIN_THROUGHPUT,
  GUILDHALL_GOOD_MIN_TONNES,
  GUILDHALL_MIN_GOODS,
  MANUFACTORY_MIN_OUTPUT,
  MARKET_MIN_THROUGHPUT_PER_HEAD,
  SETTLEMENT_PROSPERITY_MAX,
  SETTLEMENT_PROSPERITY_MIN,
  WAREHOUSE_MIN_THROUGHPUT,
} from '../src/settlement-commerce.js';
import { hashWorldState } from './helpers/hash-world.js';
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
  decideCartUpgrades,
  decidePavedUpgrades,
  pavingBudgets,
  weightedTraffic,
  PAVING_BUDGET_PER_CAPITA,
  type UpgradeCandidate,
  buildDemand,
  settlementCostMatrix,
  settlementCostMatrices,
  marketDistanceFactor,
  MARKET_REFERENCE_COST,
  BORDER_CAPITAL_TONNES_PER_CAPITA,
  MARKET_TONNES_PER_CAPITA,
  MODE_COST_PER_TONNE_KM,
  PORT_TRANSFER_COST,
  REACH_COST,
  SURFACE_CHANGE_COST,
  NEIGHBOUR_TONNES_PER_CAPITA,
  STATE_TIER_MULT,
  STATE_TONNES_PER_CAPITA,
  type DemandPair,
  type EconSettlement,
  type GoodTonnes,
  type TransportEdge,
  type TransportGraph,
} from '../src/economy-trade.js';

// The rules checked here are the design's (wave 2A economy and road hierarchy design, and the owner
// rulings it records), not the code's. The coefficients are the builder's and are read from the
// source by name, so a test states the rule and not a number that happens to come out.

// Whichever test first asks for a shared world pays the seconds it takes to generate.
vi.setConfig({ testTimeout: 120_000 });

/** Runs `build` the first time it is asked for and gives the same result every time after. */
function once<T>(build: () => T): () => T {
  let made = false;
  let value: T;
  return () => {
    if (!made) {
      value = build();
      made = true;
    }
    return value;
  };
}

/**
 * The default world for seed 2026 (the calibration world `continents-2026`), read back from the
 * worlds kept on disk. Tests only read it; a test that has to change a world works on a copy.
 */
const defaultWorld = (): WorldState => railWorld('continents-2026');

/**
 * A world generated as far as its settlements: terrain, climate, biomes, cultures, polities and
 * settlements, in the order `generateWorld` runs them, with no roads, rail or economy. Base
 * population and production read only the terrain and the settlements, so they need no more.
 */
function settledWorld(worldSeed: number, overrides: WorldGenerationOverrides): WorldState {
  const meta = createWorldMeta(worldSeed, overrides);
  const mesh = buildMesh(meta);
  const state: WorldState = {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: cloneBuiltInNamebases(),
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
  };
  generateTopology(state);
  generateClimateAndHydrology(state);
  generateBiomes(state);
  generateSettlementsAndPolities(state);
  return state;
}

describe('production and demand', () => {
  const state = defaultWorld;
  const pop = once(() => computeBasePopulations(state()));
  const goods = once(() => computeProductionAndDemand(state(), pop(), new Map(), new Map()));
  // Spices grow only in tropical forest, so all 16 goods are only seen with a tropical world as well.
  const tropicGoods = once(() => {
    const tropics = settledWorld(2026, { climateBand: 'tropical' });
    return computeProductionAndDemand(tropics, computeBasePopulations(tropics), new Map(), new Map());
  });

  it('base population stays inside the tier range', () => {
    const range: Record<Settlement['administrativeTier'], readonly [number, number]> = {
      capital: [22_000, 85_000],
      provincial: [8_000, 24_000],
      municipal: [2_200, 9_000],
      none: [250, 2_100],
    };
    for (const s of state().settlements) {
      const [lo, hi] = range[s.administrativeTier];
      expect(pop().get(s.id)).toBeGreaterThanOrEqual(lo);
      expect(pop().get(s.id)).toBeLessThanOrEqual(hi);
    }
  });
  it('surplusDeficit equals production minus demand for every good', () => {
    for (const g of goods().values())
      for (const good of TRADE_GOODS)
        expect(g.surplusDeficit[good] ?? 0).toBeCloseTo((g.production[good] ?? 0) - (g.demand[good] ?? 0), 6);
  });
  it('every one of the 16 goods is produced somewhere and demanded somewhere', () => {
    const all = [...goods().values(), ...tropicGoods().values()];
    for (const good of TRADE_GOODS) {
      expect(all.some((g) => (g.production[good] ?? 0) > 0), good).toBe(true);
      expect(all.some((g) => (g.demand[good] ?? 0) > 0), good).toBe(true);
    }
  });

  describe('manufacturing and demand details', () => {
    const town = once(() => state().settlements.find((s) => s.administrativeTier === 'provincial')!);
    const none = once(() => state().settlements.find((s) => s.administrativeTier === 'none')!);
    const one = (id: number, inputs: GoodTonnes) =>
      computeProductionAndDemand(state(), pop(), new Map(), new Map([[id, inputs]])).get(id)!;
    const capShare = (id: number) =>
      (pop().get(id)! * WORKSHOP_SHARE[state().settlements.find((s) => s.id === id)!.administrativeTier] * TONNES_PER_WORKSHOP_WORKER) / MANUFACTURED_TRADE_GOODS.length;

    it('output is positive and limited by the scarcest input', () => {
      const r = one(town().id, { ore: 1e9, timber: 30 });
      expect(r.production.metalware).toBeCloseTo(30 / INPUT_TONNES_PER_OUTPUT, 6);
      const rich = one(town().id, { ore: 1e9, timber: 1e9 });
      expect(rich.production.metalware).toBeCloseTo(capShare(town().id), 6);
    });
    it('consumed inputs are added to demand', () => {
      const r = one(town().id, { ore: 1e9, timber: 1e9 });
      const base = pop().get(town().id)! * DEMAND_TONNES_PER_CAPITA.ore * (PROSPERITY_DEMAND_BASE + DEFAULT_PROSPERITY);
      expect(r.demand.ore).toBeCloseTo(base + r.production.metalware! * INPUT_TONNES_PER_OUTPUT, 6);
    });
    it('pottery is limited by capacity only', () => {
      expect(one(town().id, {}).production.pottery).toBeCloseTo(capShare(town().id), 6);
    });
    it('none-tier settlements make no manufactured goods', () => {
      const r = one(none().id, { ore: 1e9, timber: 1e9, wool: 1e9 });
      for (const good of TRADE_GOODS)
        if (TRADE_GOOD_SPECS[good].category === 'manufactured') expect(r.production[good] ?? 0).toBe(0);
    });
    it('pinned settlements keep their population', () => {
      const s0 = state().settlements[0]!;
      const pinnedState = { ...state(), settlements: state().settlements.map((s) => (s === s0 ? { ...s, pinned: true, population: 12_345 } : s)) };
      expect(computeBasePopulations(pinnedState).get(s0.id)).toBe(12_345);
    });
    it('prosperity scales only non-staple demand', () => {
      const hi = computeProductionAndDemand(state(), pop(), new Map([[town().id, 1]]), new Map()).get(town().id)!;
      const lo = computeProductionAndDemand(state(), pop(), new Map([[town().id, 0]]), new Map()).get(town().id)!;
      for (const good of TRADE_GOODS) {
        if (STAPLE_GOODS.has(good)) expect(hi.demand[good]).toBeCloseTo(lo.demand[good]!, 9);
        else expect(hi.demand[good]!).toBeGreaterThan(lo.demand[good]!);
      }
    });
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
  // With a trail and a sea lane of the same length between two ports, land and sea cost the same at
  // 2 × PORT_TRANSFER_COST / (trail − sea) km: the quay charge at both ends against the dearer haul.
  const breakEvenKm = (2 * PORT_TRANSFER_COST) / (MODE_COST_PER_TONNE_KM.trail - MODE_COST_PER_TONNE_KM.sea);
  it.each([
    [
      'goods take a coastal hop of half the break-even length by land',
      { km: breakEvenKm * 0.5, byTrail: 100, bySea: 0, cost: breakEvenKm * 0.5 * MODE_COST_PER_TONNE_KM.trail },
    ],
    [
      'bulk goods between two ports twice the break-even length apart go by sea, not the coast trail',
      {
        km: breakEvenKm * 2,
        byTrail: 0,
        bySea: 100,
        cost: breakEvenKm * 2 * MODE_COST_PER_TONNE_KM.sea + 2 * PORT_TRANSFER_COST,
      },
    ],
  ])('%s', (_claim, { km, byTrail, bySea, cost }) => {
    const graph = g(2, [
      { a: 0, b: 1, lengthKm: km, mode: 'trail' },
      { a: 0, b: 1, lengthKm: km, mode: 'sea' },
    ]);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 2, tonnes: 100, cls: 'goods', good: 'grain' }]);
    expect(r.edgeTraffic[0]!.goods).toBe(byTrail);
    expect(r.edgeTraffic[1]!.goods).toBe(bySea);
    expect(settlementCostMatrix(graph, [1, 2])[0]![1]).toBeCloseTo(cost, 6);
  });
  it('assignment prefers a slightly longer all-cart path over one that alternates surfaces', () => {
    // A: cart 10 km, trail 2 km, cart 10 km (two repacks). B: one cart road 26 km.
    const graph = g(4, [
      { a: 0, b: 1, lengthKm: 10, mode: 'unpaved-road' },
      { a: 1, b: 2, lengthKm: 2, mode: 'trail' },
      { a: 2, b: 3, lengthKm: 10, mode: 'unpaved-road' },
      { a: 0, b: 3, lengthKm: 26, mode: 'unpaved-road' },
    ]);
    const cart = MODE_COST_PER_TONNE_KM['unpaved-road'];
    const alternating = 20 * cart + 2 * MODE_COST_PER_TONNE_KM.trail;
    // Precondition: without repacking, the alternating path is cheaper.
    expect(alternating).toBeLessThan(26 * cart);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 4, tonnes: 100, cls: 'goods', good: 'grain' }]);
    expect(r.edgeTraffic[3]!.goods).toBe(100);
    expect(r.edgeTraffic[1]!.goods).toBe(0);
    expect(settlementCostMatrix(graph, [1, 2, 3, 4])[0]![3]).toBeCloseTo(26 * cart, 6);
    // Reaching the middle of A from 1 pays one repack, at the trail.
    expect(settlementCostMatrix(graph, [1, 2, 3, 4])[0]![2]).toBeCloseTo(
      Math.min(10 * cart + 2 + SURFACE_CHANGE_COST.trailRoad, 26 * cart + 10 * cart),
      6,
    );
  });
  it('a journey starts and ends in a settlement with no land-surface change charged at the ends', () => {
    const graph = g(2, [{ a: 0, b: 1, lengthKm: 30, mode: 'paved-road' }]);
    expect(settlementCostMatrix(graph, [1, 2])[0]![1]).toBeCloseTo(30 * MODE_COST_PER_TONNE_KM['paved-road'], 6);
  });
  it('charges the partial re-load between cart and paved, and the full repack between trail and road', () => {
    expect(SURFACE_CHANGE_COST.cartPaved).toBeLessThan(SURFACE_CHANGE_COST.trailRoad);
    expect(SURFACE_CHANGE_COST.trailRoad).toBeLessThan(PORT_TRANSFER_COST);
    const graph = g(4, [
      { a: 0, b: 1, lengthKm: 10, mode: 'paved-road' },
      { a: 1, b: 2, lengthKm: 10, mode: 'unpaved-road' },
      { a: 2, b: 3, lengthKm: 10, mode: 'trail' },
    ]);
    const m = settlementCostMatrix(graph, [1, 2, 3, 4]);
    const expected =
      10 * (MODE_COST_PER_TONNE_KM['paved-road'] + MODE_COST_PER_TONNE_KM['unpaved-road'] + MODE_COST_PER_TONNE_KM.trail) +
      SURFACE_CHANGE_COST.cartPaved +
      SURFACE_CHANGE_COST.trailRoad;
    expect(m[0]![3]).toBeCloseTo(expected, 6);
    expect(m[3]![0]).toBeCloseTo(expected, 6);
  });
  it('charges a transfer at every boundary between land and water, including both ends', () => {
    const graph = g(3, [
      { a: 0, b: 1, lengthKm: 10, mode: 'trail' },
      { a: 1, b: 2, lengthKm: 100, mode: 'sea' },
    ]);
    const m = settlementCostMatrix(graph, [1, 2, 3]);
    expect(m[0]![2]).toBeCloseTo(10 * MODE_COST_PER_TONNE_KM.trail + PORT_TRANSFER_COST + 100 * MODE_COST_PER_TONNE_KM.sea + PORT_TRANSFER_COST, 6);
    expect(m[0]![2]).toBeCloseTo(m[2]![0]!, 6);
  });
  it('ships a good cheapest-first and never beyond its reach', () => {
    const s = [econ(1, { grain: +500 }), econ(2, { grain: -300 }), econ(3, { grain: -300 })];
    const cost = (a: number, b: number) =>
      a === 1 && b === 2 ? REACH_COST.bulk / 3 : a === 1 && b === 3 ? REACH_COST.bulk * 2.5 : Infinity;
    const goods = buildDemand(s, cost, []).filter((p) => p.cls === 'goods');
    expect(goods).toEqual([{ fromId: 1, toId: 2, tonnes: 300, cls: 'goods', good: 'grain' }]);
  });
  it('world shipments of a good never exceed world surplus or deficit', () => {
    const state = defaultWorld();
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
      REACH_COST[TRADE_GOOD_SPECS[p.good!].valueToWeight],
    );
  });
  it('a settlement no route reaches cannot be traded with: its cost is infinite and it gets no throughput and no arrivals', () => {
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
      { fromId: 3, toId: 2, tonnes: MARKET_TONNES_PER_CAPITA * 4_000 * marketDistanceFactor(10), cls: 'market' },
      { fromId: 4, toId: 3, tonnes: MARKET_TONNES_PER_CAPITA * 500 * marketDistanceFactor(10), cls: 'market' },
    ]);
    const state = d.filter((p) => p.cls === 'state');
    expect(state).toContainEqual({ fromId: 2, toId: 1, tonnes: STATE_TONNES_PER_CAPITA * STATE_TIER_MULT.provincial * 10_000, cls: 'state' });
    expect(state).toContainEqual({ fromId: 4, toId: 1, tonnes: STATE_TONNES_PER_CAPITA * STATE_TIER_MULT.none * 500, cls: 'state' });
    // Bordering capitals: in proportion to the geometric mean of both capitals' populations (fix ruling C).
    expect(state).toContainEqual({ fromId: 1, toId: 5, tonnes: BORDER_CAPITAL_TONNES_PER_CAPITA * Math.sqrt(40_000 * 30_000), cls: 'state' });
    expect(state.some((p) => p.fromId === 1 && p.toId !== 5)).toBe(false);
    expect(state.some((p) => p.fromId === 5 && p.toId !== 1)).toBe(false);
  });
  it('every neighbour pair trades market tonnage in proportion to the smaller population, once per pair', () => {
    const s = [econ(1, {}, 'none', 800), econ(2, {}, 'none', 1_500), econ(3, {}, 'municipal', 4_000), econ(4, {}, 'none', 600)];
    const cost = (a: number, b: number) => (a === 4 || b === 4 ? Number.POSITIVE_INFINITY : Math.abs(a - b) * 10);
    const market = buildDemand(s, cost, [], [[2, 1], [1, 2], [2, 3], [3, 4], [1, 99]]).filter((p) => p.cls === 'market');
    // 2 → 3 is both village 2's market pair and a link neighbour pair: one pair, the larger tonnage.
    expect(market).toEqual([
      { fromId: 1, toId: 3, tonnes: MARKET_TONNES_PER_CAPITA * 800 * marketDistanceFactor(20), cls: 'market' },
      {
        fromId: 2,
        toId: 3,
        tonnes: Math.max(MARKET_TONNES_PER_CAPITA, NEIGHBOUR_TONNES_PER_CAPITA) * 1_500 * marketDistanceFactor(10),
        cls: 'market',
      },
      { fromId: 1, toId: 2, tonnes: NEIGHBOUR_TONNES_PER_CAPITA * 800 * marketDistanceFactor(10), cls: 'market' },
    ]);
    expect(NEIGHBOUR_TONNES_PER_CAPITA).toBeGreaterThan(0);
  });
  it('market pairing skips unreachable partners', () => {
    const s = [econ(1, {}, 'provincial', 10_000), econ(2, {}, 'provincial', 10_000), econ(3, {}, 'none', 500)];
    const cost = (a: number, b: number) => (a === 3 && b === 2 ? 70 : Number.POSITIVE_INFINITY);
    const m = buildDemand(s, cost, []).filter((p) => p.cls === 'market');
    expect(m).toEqual([{ fromId: 3, toId: 2, tonnes: MARKET_TONNES_PER_CAPITA * 500 * marketDistanceFactor(70), cls: 'market' }]);
  });
});

describe('market traffic goes by land (fix ruling A)', () => {
  // Two coastal settlements joined by a trail and by a sea lane of the same length; the sea is far
  // cheaper per tonne even after both quay charges.
  const km = 600;
  const coastal = () =>
    g(2, [
      { a: 0, b: 1, lengthKm: km, mode: 'trail' },
      { a: 0, b: 1, lengthKm: km, mode: 'sea' },
    ]);
  it('a coastal neighbour pair with a sea lane still sends its market tonnage by land', () => {
    // Precondition: by cost alone the sea wins.
    expect(km * MODE_COST_PER_TONNE_KM.sea + 2 * PORT_TRANSFER_COST).toBeLessThan(km * MODE_COST_PER_TONNE_KM.trail);
    const r = assignTraffic(coastal(), [{ fromId: 1, toId: 2, tonnes: 100, cls: 'market' }]);
    expect(r.edgeTraffic[0]!.market).toBe(100);
    expect(r.edgeTraffic[1]!.market).toBe(0);
  });
  it('goods and state traffic between the same pair still go by sea when that is cheaper', () => {
    const r = assignTraffic(coastal(), [
      { fromId: 1, toId: 2, tonnes: 100, cls: 'goods', good: 'grain' },
      { fromId: 1, toId: 2, tonnes: 10, cls: 'state' },
    ]);
    expect(r.edgeTraffic[0]!.goods + r.edgeTraffic[0]!.state).toBe(0);
    expect(r.edgeTraffic[1]!.goods).toBe(100);
    expect(r.edgeTraffic[1]!.state).toBe(10);
  });
  it('an island pair with no land path sends its market tonnage by water', () => {
    const graph = g(2, [{ a: 0, b: 1, lengthKm: km, mode: 'sea' }]);
    const r = assignTraffic(graph, [{ fromId: 1, toId: 2, tonnes: 100, cls: 'market' }]);
    expect(r.edgeTraffic[0]!.market).toBe(100);
    expect(r.throughput.get(1)).toBe(100);
  });
  it('the market cost matrix is the land cost where a land path exists, and the water cost otherwise', () => {
    // 1–2 coastal (trail and sea), 3 an island reached only by sea from 2.
    const graph = g(3, [
      { a: 0, b: 1, lengthKm: km, mode: 'trail' },
      { a: 0, b: 1, lengthKm: km, mode: 'sea' },
      { a: 1, b: 2, lengthKm: 100, mode: 'sea' },
    ]);
    const { goods, market } = settlementCostMatrices(graph, [1, 2, 3]);
    expect(goods[0]![1]).toBeCloseTo(km * MODE_COST_PER_TONNE_KM.sea + 2 * PORT_TRANSFER_COST, 6);
    expect(market[0]![1]).toBeCloseTo(km * MODE_COST_PER_TONNE_KM.trail, 6);
    expect(market[0]![2]).toBeCloseTo(goods[0]![2]!, 6);
    expect(Number.isFinite(market[0]![2]!)).toBe(true);
    // The goods matrix is exactly what settlementCostMatrix returns.
    expect(settlementCostMatrix(graph, [1, 2, 3])).toEqual(goods);
  });
  it('a village picks its market town by the market (land) cost, not the cheaper sea passage', () => {
    // Town 2 is near by sea but far by land; town 3 is nearer by land.
    const s = [econ(1, {}, 'none', 1_000), econ(2, {}, 'municipal', 5_000), econ(3, {}, 'municipal', 5_000)];
    const goodsCost = (a: number, b: number) => (a === b ? 0 : (a === 1 && b === 2) || (a === 2 && b === 1) ? 30 : 80);
    const marketCost = (a: number, b: number) => (a === b ? 0 : (a === 1 && b === 2) || (a === 2 && b === 1) ? 300 : 80);
    const m = buildDemand(s, goodsCost, [], [], marketCost).filter((p) => p.cls === 'market');
    expect(m).toEqual([{ fromId: 1, toId: 3, tonnes: MARKET_TONNES_PER_CAPITA * 1_000 * marketDistanceFactor(80), cls: 'market' }]);
  });
});

describe('market and neighbour tonnage decline with delivered cost (fix ruling B)', () => {
  it('the distance factor is 1 at no cost, continuous and strictly falling', () => {
    expect(marketDistanceFactor(0)).toBe(1);
    let prev = 1;
    for (let c = 10; c <= 2_000; c += 10) {
      const f = marketDistanceFactor(c);
      expect(f).toBeLessThan(prev);
      expect(f).toBeGreaterThan(0);
      expect(prev - f).toBeLessThan(0.2);
      prev = f;
    }
    expect(marketDistanceFactor(MARKET_REFERENCE_COST)).toBeCloseTo(0.5, 12);
  });
  it('a long link between two towns carries less neighbour traffic than a short one between the same populations', () => {
    const s = [
      econ(1, {}, 'municipal', 5_000),
      econ(2, {}, 'municipal', 5_000),
      econ(3, {}, 'municipal', 5_000),
      econ(4, {}, 'municipal', 5_000),
    ];
    // 1–2 short (70), 3–4 long (276); every other pair unreachable.
    const cost = (a: number, b: number) => {
      const k = `${Math.min(a, b)}-${Math.max(a, b)}`;
      return a === b ? 0 : k === '1-2' ? 70 : k === '3-4' ? 276 : Number.POSITIVE_INFINITY;
    };
    const m = buildDemand(s, cost, [], [[1, 2], [3, 4]]).filter((p) => p.cls === 'market');
    const short = m.find((p) => p.fromId === 1 && p.toId === 2)!;
    const long = m.find((p) => p.fromId === 3 && p.toId === 4)!;
    expect(long.tonnes).toBeLessThan(short.tonnes);
    expect(long.tonnes / short.tonnes).toBeCloseTo(marketDistanceFactor(276) / marketDistanceFactor(70), 12);
  });
  it('village-to-town market tonnage falls with the cost to the town', () => {
    const near = buildDemand([econ(1, {}, 'none', 1_000), econ(2, {}, 'municipal', 5_000)], () => 40, []);
    const far = buildDemand([econ(1, {}, 'none', 1_000), econ(2, {}, 'municipal', 5_000)], () => 400, []);
    expect(far.find((p) => p.cls === 'market')!.tonnes).toBeLessThan(near.find((p) => p.cls === 'market')!.tonnes);
  });
  it('state and goods tonnage do not decline with cost', () => {
    const s = [econ(1, { grain: 100 }, 'capital', 40_000), econ(2, { grain: -100 }, 'provincial', 10_000)];
    for (const c of [10, 140]) {
      const d = buildDemand(s, () => c, []);
      expect(d.find((p) => p.cls === 'state')!.tonnes).toBe(STATE_TONNES_PER_CAPITA * STATE_TIER_MULT.provincial * 10_000);
      expect(d.find((p) => p.cls === 'goods')!.tonnes).toBe(100);
    }
  });
});

describe('upgrade arithmetic and paving budgets', () => {
  const cart = (saving: number, build: number): UpgradeCandidate => ({
    linkId: 1,
    tier: 'unpaved-road',
    statusQuoCost: 1000,
    newTravelCost: 1000 - saving,
    buildCostByPolity: new Map([[1, build]]),
  });
  const paved = (linkId: number, benefit: number, build: Map<number, number>): UpgradeCandidate => ({
    linkId,
    tier: 'paved-road',
    statusQuoCost: 10_000,
    newTravelCost: 10_000 - benefit,
    buildCostByPolity: build,
  });
  it('upgrades exactly when the saving covers the build cost', () => {
    expect(decideCartUpgrades([cart(400, 400)])[0]!.built).toBe(true);
    expect(decideCartUpgrades([cart(399, 400)])[0]).toMatchObject({ built: false, reason: 'does-not-pay' });
  });
  it('a polity with no budget paves nothing', () => {
    const cand = paved(1, 8000, new Map([[1, 500]]));
    expect(decidePavedUpgrades([cand], new Map([[1, 0]]))[0]).toMatchObject({ built: false, reason: 'no-budget' });
  });
  it('funds the best benefit-to-cost ratio first and returns input order', () => {
    const low = paved(1, 2000, new Map([[1, 400]])); // ratio 5
    const high = paved(2, 3000, new Map([[1, 300]])); // ratio 10
    const budget = new Map([[1, 450]]);
    const out = decidePavedUpgrades([low, high], budget);
    expect(out.map((d) => d.linkId)).toEqual([1, 2]);
    expect(out[0]).toMatchObject({ built: false, reason: 'no-budget' });
    expect(out[1]).toMatchObject({ built: true, reason: 'pays' });
    expect(budget.get(1)).toBe(150);
  });
  it('breaks equal ratios by linkId', () => {
    const a = paved(7, 2000, new Map([[1, 400]]));
    const b = paved(3, 2000, new Map([[1, 400]]));
    const out = decidePavedUpgrades([a, b], new Map([[1, 400]]));
    expect(out[0]).toMatchObject({ linkId: 7, built: false, reason: 'no-budget' });
    expect(out[1]).toMatchObject({ linkId: 3, built: true });
  });
  it('does not pave unclaimed land', () => {
    const cand = paved(1, 8000, new Map([[1, 100], [0, 50]]));
    const budget = new Map([[1, 1000]]);
    expect(decidePavedUpgrades([cand], budget)[0]).toMatchObject({ built: false, reason: 'unclaimed-land' });
    expect(budget.get(1)).toBe(1000);
  });
  it('a paved candidate that does not pay is rejected before budget checks', () => {
    const cand = paved(1, 100, new Map([[1, 500]]));
    expect(decidePavedUpgrades([cand], new Map([[1, 0]]))[0]).toMatchObject({ built: false, reason: 'does-not-pay' });
  });
  it('every polity on a link pays its own share, and an unaffordable share blocks the link', () => {
    const cand = paved(1, 5000, new Map([[1, 100], [2, 300]]));
    const budget = new Map([[1, 1000], [2, 200]]);
    expect(decidePavedUpgrades([cand], budget)[0]).toMatchObject({ built: false, reason: 'no-budget' });
    expect(budget).toEqual(new Map([[1, 1000], [2, 200]]));
    const budget2 = new Map([[1, 1000], [2, 300]]);
    expect(decidePavedUpgrades([cand], budget2)[0]).toMatchObject({ built: true, reason: 'pays' });
    expect(budget2).toEqual(new Map([[1, 900], [2, 0]]));
  });
  it('on a cross-border link the other end polity pays what its neighbour cannot (rework D)', () => {
    const cand = { ...paved(1, 5000, new Map([[1, 100], [2, 300]])), endPolityIds: [1, 2] };
    const budget = new Map([[1, 1000], [2, 200]]);
    const d = decidePavedUpgrades([cand], budget)[0]!;
    expect(d).toMatchObject({ built: true, reason: 'pays' });
    expect(d.paidByPolity).toEqual(new Map([[1, 200], [2, 200]]));
    expect(budget).toEqual(new Map([[1, 800], [2, 0]]));
    // Not enough between them: nothing is spent.
    const short = new Map([[1, 150], [2, 200]]);
    expect(decidePavedUpgrades([cand], short)[0]).toMatchObject({ built: false, reason: 'no-budget' });
    expect(short).toEqual(new Map([[1, 150], [2, 200]]));
  });
  it('zero-cost candidates with positive benefit are funded first', () => {
    const free = paved(2, 10, new Map([[1, 0]]));
    const dear = paved(1, 5000, new Map([[1, 100]]));
    const out = decidePavedUpgrades([dear, free], new Map([[1, 100]]));
    expect(out[0]).toMatchObject({ built: true });
    expect(out[1]).toMatchObject({ built: true });
  });
  it('state traffic counts at a premium for paving only', () => {
    const t = { market: 10, goods: 20, state: 5 };
    expect(weightedTraffic(t, 'unpaved-road')).toBe(35);
    expect(weightedTraffic(t, 'paved-road')).toBe(30 + 5 * 8);
  });
  it('budgets scale with population times prosperity and skip unclaimed settlements', () => {
    const s = [econ(1, {}, 'provincial', 1000), econ(2, {}, 'none', 200), econ(3, {}, 'none', 400)];
    s[1]!.polityId = 1;
    s[2]!.polityId = 0;
    const b = pavingBudgets(s, new Map([[1, 1]]));
    expect(b.get(1)).toBe(PAVING_BUDGET_PER_CAPITA * (1000 * 1 + 200 * DEFAULT_PROSPERITY));
    expect(b.has(0)).toBe(false);
  });
});

describe('prosperity from income per head (ruling 15)', () => {
  it('values production by value-to-weight and adds a margin on throughput', () => {
    const production = { grain: 600, textiles: 50, spices: 2 };
    const expected =
      (600 * GOOD_VALUE[TRADE_GOOD_SPECS.grain.valueToWeight] +
        50 * GOOD_VALUE[TRADE_GOOD_SPECS.textiles.valueToWeight] +
        2 * GOOD_VALUE[TRADE_GOOD_SPECS.spices.valueToWeight] +
        TRADE_MARGIN * 1_000) /
      2_000;
    expect(incomePerHead(production, 1_000, 2_000)).toBeCloseTo(expected, 12);
    expect(incomePerHead(production, 1_000, 0)).toBe(0);
  });
  it('a town with manufactured output is more prosperous than a village of equal throughput per head', () => {
    // Same population, same throughput, same tonnes produced; the town's are worked goods.
    const village = prosperityFromIncome({ grain: 1_200 }, 2_000, 2_000);
    const town = prosperityFromIncome({ grain: 600, textiles: 300, metalware: 300 }, 2_000, 2_000);
    expect(TRADE_GOOD_SPECS.textiles.valueToWeight).not.toBe('bulk');
    expect(town).toBeGreaterThan(village);
  });
  it('rises with income and stays within its clamps', () => {
    const lo = prosperityFromIncome({}, 0, 1_000);
    const mid = prosperityFromIncome({ grain: 500 }, 500, 1_000);
    const hi = prosperityFromIncome({ spices: 1e9 }, 1e9, 1_000);
    expect(lo).toBeLessThan(mid);
    expect(mid).toBeLessThan(hi);
    expect(hi).toBeLessThanOrEqual(PROSPERITY_MAX);
    expect(lo).toBeGreaterThanOrEqual(PROSPERITY_MIN);
  });
});

describe('economy feeds the settlement ontology', () => {
  const w = defaultWorld;
  const has = (s: Settlement, kind: InstitutionKind) => s.institutions.some((i) => i.kind === kind);
  const surfaceRoutes = (state: WorldState, id: number) =>
    state.routes.filter(
      (r) =>
        r.toRuralSiteId === undefined &&
        (r.medium === 'land' || r.medium === 'sea' || r.medium === 'river') &&
        (r.fromSettlementId === id || r.toSettlementId === id),
    );
  const handlesTransfer = (state: WorldState, s: Settlement) => {
    const rs = surfaceRoutes(state, s.id);
    return rs.some((r) => r.medium === 'land') && rs.some((r) => r.medium !== 'land');
  };
  const manufactured = (s: Settlement) =>
    MANUFACTURED_TRADE_GOODS.reduce((t, g) => t + (s.economy.production[g] ?? 0), 0);
  const tph = (s: Settlement) => s.economy.tradeThroughput / s.population;

  it('settlements that handle a land-water transfer are richer on average than those that do not', () => {
    const transfer = w().settlements.filter((s) => handlesTransfer(w(), s));
    const other = w().settlements.filter((s) => !handlesTransfer(w(), s));
    expect(transfer.length).toBeGreaterThan(0);
    expect(other.length).toBeGreaterThan(0);
    const mean = (xs: Settlement[], f: (s: Settlement) => number) => xs.reduce((a, s) => a + f(s), 0) / xs.length;
    expect(mean(transfer, (s) => s.economy.prosperity)).toBeGreaterThan(mean(other, (s) => s.economy.prosperity));
    expect(mean(transfer, (s) => s.economy.tradeThroughput)).toBeGreaterThan(mean(other, (s) => s.economy.tradeThroughput));
  });

  it('a pinned settlement keeps its population when the ontology and the rail network are rebuilt', () => {
    // Rebuilding rail asks nothing of a world's size: the small rail world.
    const state = structuredClone(smallRailWorld());
    expect(state.routes.some((r) => r.medium === 'rail')).toBe(true);
    const s = state.settlements.find((x) => x.administrativeTier === 'municipal')!;
    s.pinned = true;
    s.population = 12_345;
    synthesizeSettlementOntologies(state);
    expect(s.population).toBe(12_345);
    rebuildTransportNetworks(state, 'rail');
    expect(s.population).toBe(12_345);
  });

  it('unpinned population is the road economy population, not a tier roll', () => {
    // The road economy's own record is kept beside a world only in the run that generates it; the
    // transport networks are planned after it and do not change a population.
    const generated = generateWorld(SMALL_RAIL_WORLD_OPTIONS, { stopBeforeTransport: true });
    const econ = getRoadEconomy(generated);
    expect(econ).toBeDefined();
    for (const s of generated.settlements) {
      expect(s.population, `settlement ${s.id}`).toBe(Math.round(econ!.population.get(s.id)!));
    }
  });

  it('prosperity is income-per-head prosperity plus the capital bonus, clamped', () => {
    expect(w().settlements.some((s) => s.administrativeTier === 'capital')).toBe(true);
    for (const s of w().settlements) {
      const bonus = s.administrativeTier === 'capital' ? CAPITAL_PROSPERITY_BONUS : 0;
      const base = prosperityFromIncome(s.economy.production, s.economy.tradeThroughput, s.population);
      const expected = Math.min(SETTLEMENT_PROSPERITY_MAX, Math.max(SETTLEMENT_PROSPERITY_MIN, base + bonus));
      expect(s.economy.prosperity, `settlement ${s.id}`).toBeCloseTo(expected, 12);
    }
  });

  it('running the ontology again changes nothing', () => {
    const state = structuredClone(w());
    const before = hashWorldState(state);
    synthesizeSettlementOntologies(state);
    expect(hashWorldState(state)).toBe(before);
  });

  it('commercial institutions follow throughput, mode changes and manufactured output', () => {
    const world = w();
    const polityOf = new Map(world.settlements.map((s) => [s.id, s.polityId]));
    const topProducer = new Set<number>();
    for (const g of MANUFACTURED_TRADE_GOODS) {
      let best: Settlement | undefined;
      for (const s of [...world.settlements].sort((a, b) => a.id - b.id)) {
        const t = s.economy.production[g] ?? 0;
        if (t > 0 && (!best || t > (best.economy.production[g] ?? 0))) best = s;
      }
      if (best) topProducer.add(best.id);
    }
    const expected = (s: Settlement): Record<string, boolean> => {
      const rs = surfaceRoutes(world, s.id);
      const water = rs.some((r) => r.medium !== 'land');
      const border = rs.some(
        (r) => r.medium === 'land' && polityOf.get(r.fromSettlementId) !== polityOf.get(r.toSettlementId),
      );
      const thr = s.economy.tradeThroughput;
      const above = MANUFACTURED_TRADE_GOODS.filter((g) => (s.economy.production[g] ?? 0) > GUILDHALL_GOOD_MIN_TONNES).length;
      return {
        market: tph(s) >= MARKET_MIN_THROUGHPUT_PER_HEAD,
        warehouse: thr >= WAREHOUSE_MIN_THROUGHPUT,
        'customs-house': (handlesTransfer(world, s) || border) && thr >= CUSTOMS_HOUSE_MIN_THROUGHPUT,
        caravanserai: thr >= CARAVANSERAI_MIN_THROUGHPUT && !water,
        manufactory: manufactured(s) >= MANUFACTORY_MIN_OUTPUT,
        guildhall: topProducer.has(s.id) || above >= GUILDHALL_MIN_GOODS,
      };
    };
    const seen = new Map<string, Set<boolean>>();
    for (const s of world.settlements) {
      for (const [kind, want] of Object.entries(expected(s))) {
        expect(has(s, kind as InstitutionKind), `${kind} at settlement ${s.id}`).toBe(want);
        if (!seen.has(kind)) seen.set(kind, new Set());
        seen.get(kind)!.add(want);
      }
    }
    // Every rule is exercised both ways in this world.
    for (const kind of ['market', 'warehouse', 'customs-house', 'caravanserai', 'manufactory', 'guildhall']) {
      expect([...(seen.get(kind) ?? [])].sort(), kind).toEqual([false, true]);
    }
  });

  it('sectors and surface-route pilgrimage and military traffic ignore the transit networks', () => {
    const on = smallRailWorld();
    const off = generateWorld({ ...SMALL_RAIL_WORLD_OPTIONS, transportTech: { rail: false, airship: false, teleportation: false } });
    for (const medium of ['rail', 'airship', 'teleportation']) expect(on.routes.some((r) => r.medium === medium), medium).toBe(true);
    const sectors = (state: WorldState) => state.settlements.map((s) => ({ id: s.id, sectors: s.economy.sectors }));
    expect(sectors(off)).toEqual(sectors(on));
    const surface = (state: WorldState) =>
      state.routes
        .filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river')
        .map((r) => ({ id: r.id, traffic: r.traffic }));
    expect(surface(off)).toEqual(surface(on));
  });
});
