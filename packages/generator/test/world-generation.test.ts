import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  PIN_POLITY,
  validateSettlementInvariants,
  type Route,
} from '@fantasy-maps/core';
import {
  generateRoutes,
  generateRoutesAndEconomies,
  generateSettlementsAndPolities,
  generateWorld,
  scoreCellHabitability,
  synthesizeSettlementOntologies,
} from '../src/index.js';

describe('Full Macro World Generation (Stages 0..5)', () => {
  it('generates deterministic polities, routes, and valid settlement ontologies', () => {
    const w1 = generateWorld({ worldSeed: 2026, targetCellCount: 3200, polityCount: 6, settlementCount: 45 });
    const w2 = generateWorld({ worldSeed: 2026, targetCellCount: 3200, polityCount: 6, settlementCount: 45 });

    expect(w1.polities.length).toBeGreaterThanOrEqual(3);
    expect(w1.settlements.length).toBeGreaterThanOrEqual(20);
    expect(w1.routes.length).toBeGreaterThanOrEqual(10);

    // Determinism check
    expect(w1.settlements.map((s) => s.name)).toEqual(w2.settlements.map((s) => s.name));
    expect(w1.settlements.map((s) => s.population)).toEqual(w2.settlements.map((s) => s.population));
    expect(Array.from(w1.cells.polityId)).toEqual(Array.from(w2.cells.polityId));

    // Every polity has an existing capital settlement
    const settlementById = new Map(w1.settlements.map((s) => [s.id, s]));
    for (const polity of w1.polities) {
      const cap = settlementById.get(polity.capitalSettlementId);
      expect(cap).toBeDefined();
      expect(cap!.administrativeTier).toBe('capital');
    }

    // Every settlement passes ontology invariants & populates wards + institutions
    for (const s of w1.settlements) {
      expect(validateSettlementInvariants(s)).toEqual([]);
      expect(s.institutions.length).toBeGreaterThanOrEqual(1);
      expect(s.wards.length).toBeGreaterThanOrEqual(1);
      expect(s.realizedGeometry).toBeNull();
    }
  });

  it('upholds orthogonal ontology rules, normalized sector weights, and closed boundary rings', () => {
    const world = generateWorld({ worldSeed: 4040, targetCellCount: 2800, polityCount: 6, settlementCount: 40 });

    for (const s of world.settlements) {
      expect((s.physicalForm.wallTopology as string) !== 'citadel').toBe(true);
      expect(s.boundaryPolygon.length).toBeGreaterThanOrEqual(4);
      expect(s.boundaryPolygon[0]).toEqual(s.boundaryPolygon[s.boundaryPolygon.length - 1]);

      const sectorSum = Object.values(s.economy.sectors).reduce((acc, v) => acc + (v ?? 0), 0);
      expect(sectorSum).toBeCloseTo(1.0, 2);

      for (const inst of s.institutions) {
        expect((inst.kind as string) !== 'fortress').toBe(true);
        expect(inst.kind.startsWith('grand-')).toBe(false);
        expect(inst.anchoredWardId).toBeDefined();
      }
    }

    // Routes link valid settlements with valid surface/medium combinations
    const settlementIds = new Set(world.settlements.map((s) => s.id));
    for (const r of world.routes) {
      expect(settlementIds.has(r.fromSettlementId)).toBe(true);
      expect(settlementIds.has(r.toSettlementId)).toBe(true);
      if (r.medium === 'sea') {
        expect(r.surface).toBeNull();
      } else {
        expect(r.surface).not.toBeNull();
      }
    }
  });

  it('scores habitability accurately and preserves PIN_POLITY plus pinned polities, settlements, and routes', () => {
    const world = generateWorld({ worldSeed: 777, targetCellCount: 2000, polityCount: 5, settlementCount: 30 });

    const oceanCell = Array.from({ length: world.mesh.cellCount }, (_, i) => i).find(
      (c) => world.cells.elevationMeters[c]! < 0,
    );
    if (oceanCell !== undefined) {
      expect(scoreCellHabitability(world, oceanCell)).toBe(0);
    }

    const landCell = Array.from({ length: world.mesh.cellCount }, (_, i) => i).find(
      (c) => world.cells.elevationMeters[c]! > 50 && world.cells.waterbodyId[c] === -1,
    )!;
    expect(scoreCellHabitability(world, landCell)).toBeGreaterThan(0);

    const prevBiome = world.cells.biomeId[landCell]!;
    world.cells.biomeId[landCell] = BIOMES.indexOf('ice');
    expect(scoreCellHabitability(world, landCell)).toBe(0.02);
    world.cells.biomeId[landCell] = prevBiome;

    // Pin a cell's polityId, a polity, its capital settlement, and a custom route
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
    expect(afterRoute).toBeDefined();
    expect(afterRoute.traffic.pilgrimage).toBe(0.77);
  });
});
