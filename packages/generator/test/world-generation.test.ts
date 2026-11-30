import { describe, expect, it, vi } from 'vitest';
import {
  PIN_POLITY,
  createEmptyWorldCells,
  createWorldMeta,
  haversineMeters,
  lonLatToMercatorNormalized,
  validateSettlementInvariants,
  type ManmadeWaterFeature,
  type Route,
  type WorldGenerationOverrides,
  type WorldState,
} from '@fantasy-maps/core';
import {
  buildMesh,
  cloneBuiltInNamebases,
  completeTransportNetworks,
  generateBiomes,
  generateClimateAndHydrology,
  generateRoutes,
  generateRoutesAndEconomies,
  generateSettlementsAndPolities,
  generateTopology,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
  scoreCellHabitability,
  synthesizeSettlementOntologies,
} from '../src/index.js';
import { hashWorldState } from './helpers/hash-world.js';
import { OWNER_WORLD_OPTIONS } from './helpers/rail-worlds.js';

// What is expected below comes from the design (webgl viewport and macro generator design §5, §9 and
// §10; wave 2A economy design §6.9) and from what a map must physically be (roads on land, sea lanes
// on sea), not from what the generator happens to produce. If a test here fails, the generator is
// wrong or the design has changed: do not change an expected value to match the output.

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

const EARLY_STAGES = [
  ['topology', generateTopology],
  ['climate-hydrology', generateClimateAndHydrology],
  ['biomes', generateBiomes],
  ['settlements-polities', generateSettlementsAndPolities],
] as const;

/**
 * A world generated only as far as `lastStage`, running the stages in the order `generateWorld`
 * does. Claims about terrain, water or settlements do not need roads and rail, which are most of
 * the time a world takes.
 */
function worldUpTo(
  lastStage: (typeof EARLY_STAGES)[number][0],
  worldSeed: number,
  overrides: WorldGenerationOverrides = {},
): WorldState {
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
  for (const [name, run] of EARLY_STAGES) {
    run(state);
    if (name === lastStage) break;
  }
  return state;
}

const isDryLand = (world: WorldState, c: number): boolean =>
  world.cells.waterbodyId[c] === -1 && world.cells.elevationMeters[c]! >= 0;
const isOpenSea = (world: WorldState, c: number): boolean =>
  world.cells.waterbodyId[c] === 0 && world.cells.elevationMeters[c]! < 0;

function nearestCell(world: WorldState, lon: number, lat: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let c = 0; c < world.mesh.cellCount; c++) {
    const dx = world.mesh.cellLon[c]! - lon;
    const dy = world.mesh.cellLat[c]! - lat;
    const d = dx * dx + dy * dy;
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/** The cell under each of `steps + 1` evenly spaced points on every segment of a route's drawn line. */
function cellsUnderDrawnLine(world: WorldState, route: Route, steps: number): number[] {
  const out: number[] = [];
  const pts = route.coordinates.length / 2;
  for (let i = 0; i < pts - 1; i++) {
    const x0 = route.coordinates[i * 2]!;
    const y0 = route.coordinates[i * 2 + 1]!;
    const x1 = route.coordinates[(i + 1) * 2]!;
    const y1 = route.coordinates[(i + 1) * 2 + 1]!;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      out.push(nearestCell(world, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t));
    }
  }
  return out;
}

/** A small complete world, generated once. Tests only read it. */
const SMALL_WORLD = { worldSeed: 2026, targetCellCount: 3500, polityCount: 7, settlementCount: 50 } as const;
const smallWorld = once(() => generateWorld(SMALL_WORLD));

describe("the owner's world", () => {
  // A world is generated from its seed and resolved settings alone, so equal settings are one world:
  // the rail tests check the owner's world as the calibration world `continents-2026`.
  it("the app's options for the owner's world resolve to the settings of continents-2026", () => {
    const { worldSeed, ...options } = OWNER_WORLD_OPTIONS;
    expect(createWorldMeta(worldSeed, options)).toEqual(createWorldMeta(2026, { template: 'continents' }));
  });
});

describe('a generated world', () => {
  it('is the same world, byte for byte, when generated again from the same seed and settings', () => {
    expect(hashWorldState(generateWorld(SMALL_WORLD))).toBe(hashWorldState(smallWorld()));
  });

  it('gives every polity a capital that is one of its settlements and is ranked a capital', () => {
    const world = smallWorld();
    const settlementById = new Map(world.settlements.map((s) => [s.id, s]));
    expect(world.polities.length).toBeGreaterThan(0);
    for (const polity of world.polities) {
      expect(settlementById.get(polity.capitalSettlementId)?.administrativeTier, polity.name).toBe('capital');
    }
  });

  it('gives every settlement a valid ontology, with at least one institution and one ward', () => {
    const world = smallWorld();
    expect(world.settlements.length).toBeGreaterThan(0);
    for (const s of world.settlements) {
      expect(validateSettlementInvariants(s), s.name).toEqual([]);
      expect(s.institutions.length, s.name).toBeGreaterThanOrEqual(1);
      expect(s.wards.length, s.name).toBeGreaterThanOrEqual(1);
    }
  });

  it('anchors every institution to a ward', () => {
    for (const s of smallWorld().settlements) {
      for (const inst of s.institutions) expect(inst.anchoredWardId, `${s.name} ${inst.kind}`).toBeDefined();
    }
  });

  it('closes every settlement boundary ring', () => {
    for (const s of smallWorld().settlements) {
      expect(s.boundaryPolygon[0], s.name).toEqual(s.boundaryPolygon[s.boundaryPolygon.length - 1]);
    }
  });

  it("makes every settlement's economic sector shares sum to 1", () => {
    for (const s of smallWorld().settlements) {
      const sectorSum = Object.values(s.economy.sectors).reduce((acc, v) => acc + (v ?? 0), 0);
      expect(sectorSum, s.name).toBeCloseTo(1.0, 2);
    }
  });

  it('joins two existing settlements with every route; land routes have a road surface and no other route does', () => {
    const world = smallWorld();
    const settlementIds = new Set(world.settlements.map((s) => s.id));
    expect(world.routes.length).toBeGreaterThan(0);
    for (const r of world.routes) {
      expect(settlementIds.has(r.fromSettlementId), `route ${r.id}`).toBe(true);
      expect(settlementIds.has(r.toSettlementId), `route ${r.id}`).toBe(true);
      expect(r.surface === null, `route ${r.id} (${r.medium})`).toBe(r.medium !== 'land');
    }
  });

  it('scores open sea as uninhabitable and dry lowland as habitable', () => {
    const world = smallWorld();
    const cells = Array.from({ length: world.mesh.cellCount }, (_, i) => i);
    const seaCell = cells.find((c) => world.cells.elevationMeters[c]! < 0)!;
    const landCell = cells.find((c) => world.cells.elevationMeters[c]! > 50 && world.cells.waterbodyId[c] === -1)!;
    expect(scoreCellHabitability(world, seaCell)).toBe(0);
    expect(scoreCellHabitability(world, landCell)).toBeGreaterThan(0);
  });
});

// The app shows a world before its rail, airships and teleport are planned and adds them after
// (docs/superpowers/specs/2026-11-24-staged-world-reveal-design.md). The finished world must be the
// world a one-go generation gives: the expected value below is that generation, not a recorded hash.
describe('a world generated in two stages', () => {
  const TRANSIT = ['rail', 'airship', 'teleportation'];
  const stopped = (extra: object = {}): WorldState => generateWorld({ ...SMALL_WORLD, ...extra }, { stopBeforeTransport: true });

  it('a world stopped before its transport networks has roads but no rail, airship or teleport routes', () => {
    const w = stopped();
    expect(w.routes.some((r) => r.medium === 'land')).toBe(true);
    expect(w.routes.filter((r) => TRANSIT.includes(r.medium))).toEqual([]);
  });

  it('completing the transport networks gives the same world as generating in one go', () => {
    const w = stopped();
    completeTransportNetworks(w);
    expect(w.routes.some((r) => r.medium === 'rail')).toBe(true);
    expect(hashWorldState(w)).toBe(hashWorldState(smallWorld()));
  });

  it('completing a copy of the stopped world gives the same world too', () => {
    const copy = structuredClone(stopped());
    completeTransportNetworks(copy);
    expect(hashWorldState(copy)).toBe(hashWorldState(smallWorld()));
  });

  it('with rail switched off, completing still gives the one-go world', () => {
    const tech = { transportTech: { rail: false } };
    const w = stopped(tech);
    completeTransportNetworks(w);
    expect(hashWorldState(w)).toBe(hashWorldState(generateWorld({ ...SMALL_WORLD, ...tech })));
  });
});

// The app hands a world between workers and reads finished worlds back from its cache: both are
// copies that carry nothing measured on the ground before. A resize plans roads and rail again, and
// must plan them the same on a copy as on the world where it was made (it once read the ground of
// the map before the resize where it had been kept, 2026-11-25).
describe('a world edited after being copied', () => {
  it('resized, it is the world the same resize gives where it was made', () => {
    const params = { worldSeed: 2026, targetCellCount: 3500 } as const;
    const whereMade = rescaleWorldState(generateWorld(params), 5000);
    const copied = rescaleWorldState(structuredClone(generateWorld(params)), 5000);
    expect(whereMade.routes.some((r) => r.medium === 'rail')).toBe(true);
    expect(hashWorldState(copied)).toBe(hashWorldState(whereMade));
  });
});

describe('pinned parts of a world', () => {
  it('a pinned polity cell, polity, settlement and route survive regenerating settlements, routes and the ontology', () => {
    const world = generateWorld({ worldSeed: 777, targetCellCount: 2000, polityCount: 5, settlementCount: 30 });

    const landCell = Array.from({ length: world.mesh.cellCount }, (_, i) => i).find(
      (c) => world.cells.elevationMeters[c]! > 50 && world.cells.waterbodyId[c] === -1,
    )!;
    world.cells.polityId[landCell] = 42;
    world.cells.pinnedMask[landCell] = world.cells.pinnedMask[landCell]! | PIN_POLITY;

    const pinnedPolity = world.polities[0]!;
    pinnedPolity.pinned = true;
    pinnedPolity.name = 'Pinned Realm';

    const pinnedCap = world.settlements.find((s) => s.id === pinnedPolity.capitalSettlementId)!;
    pinnedCap.pinned = true;
    pinnedCap.name = 'Pinned Capital';
    const pinnedPop = pinnedCap.population;

    const otherSettlement = world.settlements.find((s) => s.id !== pinnedCap.id)!;
    const pinnedRoute: Route = {
      id: 9999,
      medium: 'land',
      surface: 'paved-road',
      cellPath: new Uint32Array([pinnedCap.cellId, otherSettlement.cellId]),
      coordinates: Float32Array.from([pinnedCap.lon, pinnedCap.lat, otherSettlement.lon, otherSettlement.lat]),
      fromSettlementId: pinnedCap.id,
      toSettlementId: otherSettlement.id,
      traffic: { trade: 0.99, administrative: 0.5, pilgrimage: 0.77, military: 0.88 },
      pinned: true,
    };
    world.routes.push(pinnedRoute);

    generateSettlementsAndPolities(world);
    generateRoutes(world);
    synthesizeSettlementOntologies(world);
    generateRoutesAndEconomies(world);

    expect(world.cells.polityId[landCell]).toBe(42);
    expect(world.polities.some((p) => p.id === pinnedPolity.id && p.name === 'Pinned Realm')).toBe(true);
    const afterCap = world.settlements.find((s) => s.id === pinnedCap.id)!;
    expect(afterCap.name).toBe('Pinned Capital');
    expect(afterCap.population).toBe(pinnedPop);
    const afterRoute = world.routes.find((r) => r.id === 9999)!;
    expect(afterRoute.traffic.pilgrimage).toBe(0.77);
  });
});

describe('polity territory', () => {
  it('polities between them claim at least 70% of the habitable dry land', () => {
    // Territory is settled before any road is laid, so the world is generated only that far.
    const world = worldUpTo('settlements-polities', 2026, { targetCellCount: 4500, polityCount: 8, settlementCount: 60 });
    let habitable = 0;
    let claimed = 0;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (world.cells.elevationMeters[c]! < 0 || world.cells.waterbodyId[c] !== -1) continue;
      if (scoreCellHabitability(world, c) > 0.15) {
        habitable++;
        if (world.cells.polityId[c]! > 0) claimed++;
      }
    }
    expect(habitable).toBeGreaterThan(400);
    expect(claimed / habitable).toBeGreaterThanOrEqual(0.7);
  });
});

describe('roads stay on land and sea lanes on the sea', () => {
  const SEEDS = [2026, 42] as const;
  const worlds = new Map<number, WorldState>();
  const routeWorld = (seed: number): WorldState => {
    let world = worlds.get(seed);
    if (!world) {
      world = generateWorld({ worldSeed: seed, targetCellCount: 4500, polityCount: 7, settlementCount: 55 });
      worlds.set(seed, world);
    }
    return world;
  };

  it.each(SEEDS)('seed %i: every land route crosses only dry-land cells, and its drawn line never leaves dry land', (seed) => {
    const world = routeWorld(seed);
    const landRoutes = world.routes.filter((r) => r.medium === 'land');
    expect(landRoutes.length).toBeGreaterThan(5);
    const offLand: string[] = [];
    for (const route of landRoutes) {
      if (route.cellPath.length < 2) offLand.push(`route ${route.id} has no path`);
      for (const cid of route.cellPath) {
        if (!isDryLand(world, cid)) offLand.push(`route ${route.id} crosses cell ${cid}`);
      }
      for (const cid of cellsUnderDrawnLine(world, route, 4)) {
        if (!isDryLand(world, cid)) offLand.push(`route ${route.id} is drawn over cell ${cid}`);
      }
    }
    expect(offLand).toEqual([]);
  });

  it.each(SEEDS)('seed %i: every sea lane crosses only open sea between its two harbours, and its drawn line never crosses land or a lake', (seed) => {
    const world = routeWorld(seed);
    const settlementById = new Map(world.settlements.map((s) => [s.id, s]));
    const seaRoutes = world.routes.filter((r) => r.medium === 'sea');
    expect(seaRoutes.length).toBeGreaterThan(0);
    const offSea: string[] = [];
    for (const route of seaRoutes) {
      const harbours = new Set([
        settlementById.get(route.fromSettlementId)!.cellId,
        settlementById.get(route.toSettlementId)!.cellId,
      ]);
      if (route.cellPath.length < 3) offSea.push(`lane ${route.id} has no water between its harbours`);
      for (const cid of route.cellPath.slice(1, -1)) {
        if (!isOpenSea(world, cid)) offSea.push(`lane ${route.id} crosses cell ${cid}`);
      }
      for (const cid of cellsUnderDrawnLine(world, route, 8)) {
        if (!harbours.has(cid) && !isOpenSea(world, cid)) offSea.push(`lane ${route.id} is drawn over cell ${cid}`);
      }
    }
    expect(offSea).toEqual([]);
  });

  it.each(SEEDS)('seed %i: every sea lane stays strictly outside the drawn landmass polygons (never crossing coasts or peninsulas)', (seed) => {
    const world = routeWorld(seed);
    const seaRoutes = world.routes.filter((r) => r.medium === 'sea');
    expect(seaRoutes.length).toBeGreaterThan(0);

    const pointInRing = (px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i]![0];
        const yi = ring[i]![1];
        const xj = ring[j]![0];
        const yj = ring[j]![1];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const ringBoxes = world.landmassPolygons.map((ring) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { ring, minX, minY, maxX, maxY };
    });
    const inLandmass = (px: number, py: number): boolean => {
      let parity = 0;
      for (const b of ringBoxes) {
        if (px < b.minX || px > b.maxX || py < b.minY || py > b.maxY) continue;
        if (pointInRing(px, py, b.ring)) parity ^= 1;
      }
      return parity === 1;
    };
    const segCross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean => {
      if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) return false;
      if (Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return false;
      const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
        (qx - px) * (ry - py) - (qy - py) * (rx - px);
      const o1 = o(ax, ay, bx, by, cx, cy);
      const o2 = o(ax, ay, bx, by, dx, dy);
      const o3 = o(cx, cy, dx, dy, ax, ay);
      const o4 = o(cx, cy, dx, dy, bx, by);
      return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
    };
    const crossesCoast = (ax: number, ay: number, bx: number, by: number): boolean => {
      const minX = Math.min(ax, bx);
      const maxX = Math.max(ax, bx);
      const minY = Math.min(ay, by);
      const maxY = Math.max(ay, by);
      for (const b of ringBoxes) {
        if (maxX < b.minX || minX > b.maxX || maxY < b.minY || minY > b.maxY) continue;
        const ring = b.ring;
        for (let i = 0; i < ring.length - 1; i++) {
          if (segCross(ax, ay, bx, by, ring[i]![0], ring[i]![1], ring[i + 1]![0], ring[i + 1]![1])) return true;
        }
      }
      return false;
    };

    const hits: string[] = [];
    for (const route of seaRoutes) {
      const c = route.coordinates;
      const nPts = c.length / 2;
      for (let i = 0; i < nPts; i++) {
        if (inLandmass(c[i * 2]!, c[i * 2 + 1]!)) {
          hits.push(`lane ${route.id} vertex ${i}/${nPts - 1} lies on drawn land`);
          break;
        }
      }
      for (let i = 0; i < nPts - 1; i++) {
        if (crossesCoast(c[i * 2]!, c[i * 2 + 1]!, c[(i + 1) * 2]!, c[(i + 1) * 2 + 1]!)) {
          hits.push(`lane ${route.id} segment ${i}/${nPts - 2} crosses coastline`);
          break;
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it.each(SEEDS)('seed %i: every river route stays on its river channel or open sea, never cutting across dry land', (seed) => {
    const world = routeWorld(seed);
    const riverRoutes = world.routes.filter((r) => r.medium === 'river');
    expect(riverRoutes.length).toBeGreaterThan(0);

    const pointInRing = (px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i]![0];
        const yi = ring[i]![1];
        const xj = ring[j]![0];
        const yj = ring[j]![1];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const ringBoxes = world.landmassPolygons.map((ring) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of ring) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      return { ring, minX, minY, maxX, maxY };
    });
    const inLandmass = (px: number, py: number): boolean => {
      let parity = 0;
      for (const b of ringBoxes) {
        if (px < b.minX || px > b.maxX || py < b.minY || py > b.maxY) continue;
        if (pointInRing(px, py, b.ring)) parity ^= 1;
      }
      return parity === 1;
    };
    const distPtSegMeters = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      return haversineMeters(px, py, ax + t * dx, ay + t * dy, world.meta.planetRadiusMeters);
    };
    const minDistToRiverMeters = (px: number, py: number): number => {
      let best = Infinity;
      for (const rv of world.rivers) {
        const c = rv.coordinates;
        for (let i = 0; i + 3 < c.length; i += 2) {
          const d = distPtSegMeters(px, py, c[i]!, c[i + 1]!, c[i + 2]!, c[i + 3]!);
          if (d < best) best = d;
        }
      }
      return best;
    };

    const offWater: string[] = [];
    for (const route of riverRoutes) {
      const c = route.coordinates;
      const nPts = c.length / 2;
      for (let i = 0; i < nPts - 1; i++) {
        const x0 = c[i * 2]!;
        const y0 = c[i * 2 + 1]!;
        const x1 = c[(i + 1) * 2]!;
        const y1 = c[(i + 1) * 2 + 1]!;
        for (let s = 0; s <= 12; s++) {
          const t = s / 12;
          const px = x0 + (x1 - x0) * t;
          const py = y0 + (y1 - y0) * t;
          if (!inLandmass(px, py)) continue;
          const dRiver = minDistToRiverMeters(px, py);
          if (dRiver > 1500) {
            offWater.push(`river route ${route.id} seg ${i}/${nPts - 2} crosses dry land ${(dRiver / 1000).toFixed(1)}km from any river`);
            break;
          }
        }
        if (offWater.length > 0 && offWater[offWater.length - 1]!.startsWith(`river route ${route.id} `)) break;
      }
    }
    expect(offWater).toEqual([]);
  });

  it.each(SEEDS)('seed %i: every land route and sea lane is drawn as a curve, with at least three points for each cell it steps to', (seed) => {
    const world = routeWorld(seed);
    for (const route of world.routes.filter((r) => r.medium === 'land' || r.medium === 'sea')) {
      expect(route.coordinates.length / 2, `route ${route.id}`).toBeGreaterThanOrEqual((route.cellPath.length - 1) * 3);
    }
  });
});

describe('terrain and water of the default-size world', () => {
  // Terrain, lakes and rivers are finished before settlements and roads, so only those stages run.
  const terrain = once(() => worldUpTo('climate-hydrology', 2026));

  it('a world generated with no cell count asked for has about 32,000 cells', () => {
    expect(terrain().mesh.cellCount).toBeGreaterThanOrEqual(32_000 * 0.9);
    expect(terrain().mesh.cellCount).toBeLessThanOrEqual(32_000 * 1.1);
  });

  it('is 20-65% land: mostly lowland, some upland, a minority of mountains, with peaks between 2,200 and 4,500 m', () => {
    const world = terrain();
    let land = 0;
    let lowlands = 0;
    let uplands = 0;
    let mountains = 0;
    let maxElev = -Infinity;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      const elev = world.cells.elevationMeters[c]!;
      if (elev < 0) continue;
      land++;
      if (elev <= 450) lowlands++;
      else if (elev <= 1200) uplands++;
      else mountains++;
      if (elev > maxElev) maxElev = elev;
    }
    const landFrac = land / world.mesh.cellCount;
    expect(landFrac).toBeGreaterThanOrEqual(0.2);
    expect(landFrac).toBeLessThanOrEqual(0.65);
    expect(lowlands / land).toBeGreaterThanOrEqual(0.55);
    expect(uplands / land).toBeGreaterThanOrEqual(0.08);
    expect(mountains / land).toBeGreaterThanOrEqual(0.04);
    expect(mountains / land).toBeLessThanOrEqual(0.24);
    expect(maxElev).toBeGreaterThanOrEqual(2200);
    expect(maxElev).toBeLessThanOrEqual(4500);
  });

  it('has at most 8 lakes and between 25 and 105 rivers', () => {
    const world = terrain();
    expect(world.waterbodies.filter((w) => w.kind !== 'ocean').length).toBeLessThanOrEqual(8);
    expect(world.rivers.length).toBeGreaterThanOrEqual(25);
    expect(world.rivers.length).toBeLessThanOrEqual(105);
  });
});

describe('rail, airships and teleportation', () => {
  const endpointsOf = (world: WorldState, medium: Route['medium']): Set<number> => {
    const ids = new Set<number>();
    for (const r of world.routes) {
      if (r.medium !== medium) continue;
      ids.add(r.fromSettlementId);
      ids.add(r.toSettlementId);
    }
    return ids;
  };
  const settlementsWith = (world: WorldState, kind: string) =>
    world.settlements.filter((s) => s.institutions.some((i) => i.kind === kind));

  it('rail routes have no road surface and run over dry land (except isolated <=3 km railway bridges)', () => {
    const world = smallWorld();
    for (const r of world.routes.filter((x) => x.medium === 'rail')) {
      expect(r.surface, `route ${r.id}`).toBeNull();
      expect(r.cellPath.length, `route ${r.id}`).toBeGreaterThanOrEqual(2);
      // Endpoints must be dry land, and any intermediate water cell must be a single-cell
      // railway bridge (RAILWAY_ENGINEERING_RULES.bridgeMaxWaterKm) flanked by dry land.
      const invalidWaterCells: number[] = [];
      for (let i = 0; i < r.cellPath.length; i++) {
        const cid = r.cellPath[i]!;
        if (isDryLand(world, cid)) continue;
        const isIsolatedBridge =
          i > 0 &&
          i < r.cellPath.length - 1 &&
          isDryLand(world, r.cellPath[i - 1]!) &&
          isDryLand(world, r.cellPath[i + 1]!);
        if (!isIsolatedBridge) invalidWaterCells.push(cid);
      }
      expect(invalidWaterCells, `route ${r.id}`).toEqual([]);
    }
  });

  it('an airship route is a direct hop between two settlements, with no road surface', () => {
    for (const r of smallWorld().routes.filter((x) => x.medium === 'airship')) {
      expect(r.surface, `route ${r.id}`).toBeNull();
      expect(r.cellPath.length, `route ${r.id}`).toBe(2);
    }
  });

  it('a teleportation route is a direct hop drawn as a straight line between its two circles', () => {
    const teleportRoutes = smallWorld().routes.filter((r) => r.medium === 'teleportation');
    expect(teleportRoutes.length).toBeGreaterThanOrEqual(2);
    for (const r of teleportRoutes) {
      expect(r.surface).toBeNull();
      expect(r.cellPath.length).toBe(2);
      const vCount = r.coordinates.length / 2;
      expect(vCount).toBeGreaterThanOrEqual(2);
      const [nx0, ny0] = lonLatToMercatorNormalized(r.coordinates[0]!, r.coordinates[1]!);
      const [nx1, ny1] = lonLatToMercatorNormalized(r.coordinates[(vCount - 1) * 2]!, r.coordinates[(vCount - 1) * 2 + 1]!);
      const chordLen = Math.hypot(nx1 - nx0, ny1 - ny0);
      expect(chordLen).toBeGreaterThan(0);
      for (let i = 1; i < vCount - 1; i++) {
        const [nxi, nyi] = lonLatToMercatorNormalized(r.coordinates[i * 2]!, r.coordinates[i * 2 + 1]!);
        const perpDist = Math.abs((nx1 - nx0) * (nyi - ny0) - (ny1 - ny0) * (nxi - nx0)) / chordLen;
        expect(perpDist / chordLen).toBeLessThan(1e-5);
      }
    }
  });

  it('a settlement has a rail station exactly when a rail route ends there, and the station is a commercial gateway', () => {
    const world = smallWorld();
    const stations = settlementsWith(world, 'rail-station');
    expect(new Set(stations.map((s) => s.id))).toEqual(endpointsOf(world, 'rail'));
    for (const s of stations) {
      const station = s.institutions.find((i) => i.kind === 'rail-station')!;
      expect(station.domain, s.name).toBe('commercial');
      expect(station.distribution, s.name).toBe('portal');
    }
  });

  it('a settlement has a skyport exactly when an airship route ends there, and the skyport is commercial', () => {
    const world = smallWorld();
    const skyports = settlementsWith(world, 'skyport');
    expect(new Set(skyports.map((s) => s.id))).toEqual(endpointsOf(world, 'airship'));
    for (const s of skyports) {
      expect(s.institutions.find((i) => i.kind === 'skyport')!.domain, s.name).toBe('commercial');
    }
  });
});

describe('everyday places in settlements', () => {
  it('a 50-settlement world has man-made water features of several kinds, parks or gardens and parkland in at least one settlement per polity, and taverns and inns in many', () => {
    const world = smallWorld();
    const waterFeatures = new Set<ManmadeWaterFeature>(world.settlements.flatMap((s) => s.physicalForm.waterFeatures));
    const withKind = (...kinds: string[]) =>
      world.settlements.filter((s) => s.institutions.some((i) => kinds.includes(i.kind))).length;
    const withParkland = world.settlements.filter((s) => s.wards.some((w) => w.landUse === 'parkland')).length;

    expect(waterFeatures.size).toBeGreaterThanOrEqual(2);
    expect(withKind('park', 'garden')).toBeGreaterThanOrEqual(world.polities.length);
    expect(withParkland).toBeGreaterThanOrEqual(world.polities.length);
    expect(withKind('tavern')).toBeGreaterThanOrEqual(15);
    expect(withKind('inn')).toBeGreaterThanOrEqual(10);
  });
});

describe('changing the scale, climate band or rotation of a finished world', () => {
  it('keeps every elevation, water body, polity and name, moves every point with the sheet, rescales route lengths and recomputes only the climate', () => {
    const world = generateWorld({
      worldSeed: 2026,
      targetCellCount: 2800,
      formatId: '16:9',
      orientation: 'landscape',
      mapWidthKm: 1600,
      climateBand: 'temperate',
      temperatureOffsetC: 0,
      polityCount: 5,
      settlementCount: 35,
    });

    const origElev = Float32Array.from(world.cells.elevationMeters);
    const origWaterbodyIds = Int32Array.from(world.cells.waterbodyId);
    const origPolityIds = Uint16Array.from(world.cells.polityId);
    const origSettlementNames = world.settlements.map((s) => s.name);
    const origRouteLengths = world.routes.map((r) => r.lengthMeters ?? 0);
    expect(origRouteLengths.every((len) => len > 0)).toBe(true);

    const sheetUvOf = (bounds: typeof world.meta.bounds, lon: number, lat: number): [number, number] => {
      const [nxMin, nySouth] = lonLatToMercatorNormalized(bounds.minLon, bounds.minLat);
      const [nxMax, nyNorth] = lonLatToMercatorNormalized(bounds.maxLon, bounds.maxLat);
      const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
      return [(nx - nxMin) / (nxMax - nxMin), (ny - nySouth) / (nyNorth - nySouth)];
    };

    const s0 = world.settlements[0]!;
    const [su0, sv0] = sheetUvOf(world.meta.bounds, s0.lon, s0.lat);

    // 1. rescaleWorldState: double physical scale (1600km -> 3200km)
    rescaleWorldState(world, 3200);
    expect(world.meta.params.mapWidthKm).toBe(3200);
    expect(world.cells.elevationMeters).toEqual(origElev);
    expect(world.cells.waterbodyId).toEqual(origWaterbodyIds);
    expect(world.cells.polityId).toEqual(origPolityIds);
    expect(world.settlements.map((s) => s.name)).toEqual(origSettlementNames);

    const [suRescaled, svRescaled] = sheetUvOf(world.meta.bounds, world.settlements[0]!.lon, world.settlements[0]!.lat);
    expect(suRescaled).toBeCloseTo(su0, 5);
    expect(svRescaled).toBeCloseTo(sv0, 5);

    // Route lengths scale up roughly 2x and match haversineMeters along remapped coordinates
    for (let i = 0; i < world.routes.length; i++) {
      const r = world.routes[i]!;
      expect(r.lengthMeters).toBeDefined();
      expect(r.lengthMeters!).toBeGreaterThan(origRouteLengths[i]! * 1.75);
      expect(r.lengthMeters!).toBeLessThan(origRouteLengths[i]! * 2.25);

      let expectedLen = 0;
      const n = r.coordinates.length / 2;
      for (let k = 0; k < n - 1; k++) {
        expectedLen += haversineMeters(
          r.coordinates[k * 2]!,
          r.coordinates[k * 2 + 1]!,
          r.coordinates[(k + 1) * 2]!,
          r.coordinates[(k + 1) * 2 + 1]!,
          world.meta.planetRadiusMeters,
        );
      }
      expect(r.lengthMeters!).toBeCloseTo(expectedLen, 2);
    }

    // 2. recomputeWorldClimate: shift to polar + -6C offset
    const meanTempBefore = world.cells.tempMeanC.reduce((acc, v) => acc + v, 0) / world.mesh.cellCount;
    const biomeSnapBefore = Uint8Array.from(world.cells.biomeId);

    recomputeWorldClimate(world, { climateBand: 'polar', temperatureOffsetC: -6 });
    expect(world.meta.params.climateBand).toBe('polar');
    expect(world.meta.params.temperatureOffsetC).toBe(-6);
    expect(world.cells.elevationMeters).toEqual(origElev);
    expect(world.cells.waterbodyId).toEqual(origWaterbodyIds);
    expect(world.cells.polityId).toEqual(origPolityIds);
    expect(world.settlements.map((s) => s.name)).toEqual(origSettlementNames);

    const meanTempAfter = world.cells.tempMeanC.reduce((acc, v) => acc + v, 0) / world.mesh.cellCount;
    expect(meanTempAfter).toBeLessThan(meanTempBefore - 12);
    expect(world.cells.biomeId).not.toEqual(biomeSnapBefore);

    const [suPolar, svPolar] = sheetUvOf(world.meta.bounds, world.settlements[0]!.lon, world.settlements[0]!.lat);
    expect(suPolar).toBeCloseTo(su0, 5);
    expect(svPolar).toBeCloseTo(sv0, 5);

    // 3. rotateWorldState: 90° clockwise (landscape -> portrait), then +270° back to 0
    const biomesPolar = Uint8Array.from(world.cells.biomeId);
    const tempsPolar = Float32Array.from(world.cells.tempMeanC);

    rotateWorldState(world, 1);
    expect(world.meta.params.rotationQuarterTurns).toBe(1);
    expect(world.meta.params.orientation).toBe('portrait');
    expect(world.meta.params.aspectPreset).toBe('9:16');
    expect(world.cells.elevationMeters).toEqual(origElev);
    expect(world.cells.waterbodyId).toEqual(origWaterbodyIds);
    expect(world.cells.biomeId).toEqual(biomesPolar);
    expect(world.cells.tempMeanC).toEqual(tempsPolar);

    const [suRot1, svRot1] = sheetUvOf(world.meta.bounds, world.settlements[0]!.lon, world.settlements[0]!.lat);
    expect(suRot1).toBeCloseTo(sv0, 4);
    expect(svRot1).toBeCloseTo(1 - su0, 4);

    // The settlement's cell and its boundary ring turn with it
    const [cellSu1, cellSv1] = sheetUvOf(world.meta.bounds, world.mesh.cellLon[s0.cellId]!, world.mesh.cellLat[s0.cellId]!);
    expect(Math.hypot(cellSu1 - suRot1, cellSv1 - svRot1)).toBeLessThan(0.05);
    const ring = world.settlements[0]!.boundaryPolygon;
    expect(ring[0]).toEqual(ring[ring.length - 1]);

    // Rotate 3 more quarter turns back to 0 (landscape)
    rotateWorldState(world, 3);
    expect(world.meta.params.rotationQuarterTurns).toBe(0);
    expect(world.meta.params.orientation).toBe('landscape');
    expect(world.meta.params.aspectPreset).toBe('16:9');
    expect(world.cells.elevationMeters).toEqual(origElev);

    const [suRot4, svRot4] = sheetUvOf(world.meta.bounds, world.settlements[0]!.lon, world.settlements[0]!.lat);
    expect(suRot4).toBeCloseTo(su0, 4);
    expect(svRot4).toBeCloseTo(sv0, 4);
  });
});

describe('the Taklamakan template', () => {
  it('drains its closed basin into a small terminal lake, leaves a wide dry lowland interior, and is still settled along its rivers', () => {
    // Lakes, dry land and settlements are all in place before any road is laid.
    const tak = worldUpTo('settlements-polities', 2026, {
      targetCellCount: 4000,
      template: 'taklamakan',
      polityCount: 5,
      settlementCount: 40,
    });
    let lakeCells = 0;
    let dryLowlandBasin = 0;
    for (let c = 0; c < tak.mesh.cellCount; c++) {
      if (tak.cells.waterbodyId[c]! > 0) lakeCells++;
      else if (tak.cells.waterbodyId[c] === -1 && tak.cells.elevationMeters[c]! < 1000) dryLowlandBasin++;
    }
    expect(lakeCells).toBeGreaterThan(0);
    expect(lakeCells / tak.mesh.cellCount).toBeLessThan(0.08);
    expect(dryLowlandBasin / tak.mesh.cellCount).toBeGreaterThan(0.25);
    expect(tak.settlements.length).toBeGreaterThan(10);
    expect(tak.polities.length).toBeGreaterThan(1);
    expect(tak.rivers.length).toBeGreaterThan(10);
  });
});
