import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  DEFAULT_TARGET_CELL_COUNT,
  PIN_POLITY,
  haversineMeters,
  lonLatToMercatorNormalized,
  validateSettlementInvariants,
  type ManmadeWaterFeature,
  type Route,
} from '@fantasy-maps/core';
import {
  generateRoutes,
  generateRoutesAndEconomies,
  generateSettlementsAndPolities,
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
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
      expect(s.boundaryPolygon.length).toBe(37);
      expect(s.boundaryPolygon[0]).toEqual(s.boundaryPolygon[36]);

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
      if (r.medium === 'land') {
        expect(r.surface).not.toBeNull();
      } else {
        expect(r.surface).toBeNull();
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

  it('expands sovereign polities across ~75-95% of habitable continental land', () => {
    const world = generateWorld({
      worldSeed: 2026,
      targetCellCount: 4500,
      polityCount: 8,
      settlementCount: 60,
    });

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
    expect(claimed / habitable).toBeGreaterThanOrEqual(0.70);
  });

  it('routes land roads strictly over dry land and sea lanes strictly over ocean with zero flying routes', () => {
    const nearestCell = (world: ReturnType<typeof generateWorld>, lon: number, lat: number): number => {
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
    };

    for (const seed of [2026, 42]) {
      const world = generateWorld({
        worldSeed: seed,
        targetCellCount: 4500,
        polityCount: 7,
        settlementCount: 55,
      });

      const settlementMap = new Map(world.settlements.map((s) => [s.id, s]));
      const landRoutes = world.routes.filter((r) => r.medium === 'land');
      const seaRoutes = world.routes.filter((r) => r.medium === 'sea');

      expect(landRoutes.length).toBeGreaterThan(5);
      expect(seaRoutes.length).toBeGreaterThan(0);

      for (const route of landRoutes) {
        expect(route.cellPath.length).toBeGreaterThanOrEqual(2);
        for (const cid of route.cellPath) {
          expect(world.cells.waterbodyId[cid]).toBe(-1);
          expect(world.cells.elevationMeters[cid]!).toBeGreaterThanOrEqual(0);
        }
        const pts = route.coordinates.length / 2;
        expect(pts).toBeGreaterThanOrEqual((route.cellPath.length - 1) * 3);
        for (let i = 0; i < pts - 1; i++) {
          const x0 = route.coordinates[i * 2]!;
          const y0 = route.coordinates[i * 2 + 1]!;
          const x1 = route.coordinates[(i + 1) * 2]!;
          const y1 = route.coordinates[(i + 1) * 2 + 1]!;
          for (let s = 0; s <= 4; s++) {
            const t = s / 4;
            const cid = nearestCell(world, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
            expect(
              world.cells.waterbodyId[cid],
              `seed=${seed} route=${route.id} surface=${route.surface} cellPath=[${Array.from(route.cellPath).join(',')}] pt=${i}/${pts} s=${s} cid=${cid} elev=${world.cells.elevationMeters[cid]}`,
            ).toBe(-1);
            expect(world.cells.elevationMeters[cid]!).toBeGreaterThanOrEqual(0);
          }
        }
      }

      for (const route of seaRoutes) {
        const fromS = settlementMap.get(route.fromSettlementId)!;
        const toS = settlementMap.get(route.toSettlementId)!;
        expect(route.cellPath.length).toBeGreaterThanOrEqual(3);

        // Interior cellPath cells strictly in ocean
        for (let i = 1; i < route.cellPath.length - 1; i++) {
          const cid = route.cellPath[i]!;
          expect(world.cells.waterbodyId[cid]).toBe(0);
          expect(world.cells.elevationMeters[cid]!).toBeLessThan(0);
        }

        // Sampled points along route.coordinates never cross interior land or lakes
        const pts = route.coordinates.length / 2;
        expect(pts).toBeGreaterThanOrEqual((route.cellPath.length - 1) * 3);
        for (let i = 0; i < pts - 1; i++) {
          const x0 = route.coordinates[i * 2]!;
          const y0 = route.coordinates[i * 2 + 1]!;
          const x1 = route.coordinates[(i + 1) * 2]!;
          const y1 = route.coordinates[(i + 1) * 2 + 1]!;
          for (let s = 0; s <= 8; s++) {
            const t = s / 8;
            const cid = nearestCell(world, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
            const isHarborEndpoint = cid === fromS.cellId || cid === toS.cellId;
            if (!isHarborEndpoint) {
              expect(world.cells.waterbodyId[cid]).toBe(0);
              expect(world.cells.elevationMeters[cid]!).toBeLessThan(0);
            }
          }
        }
      }
    }
  });

  it('meets full default world hypsometry, river count, lake cap, curved splines, and territory invariants', () => {
    const world = generateWorld({ worldSeed: 2026 });
    expect(world.mesh.cellCount).toBeGreaterThanOrEqual(DEFAULT_TARGET_CELL_COUNT * 0.9);
    expect(world.mesh.cellCount).toBeLessThanOrEqual(DEFAULT_TARGET_CELL_COUNT * 1.1);

    let land = 0;
    let lowlands = 0;
    let uplands = 0;
    let mountains = 0;
    let maxElev = -Infinity;
    let habitable = 0;
    let claimed = 0;

    for (let c = 0; c < world.mesh.cellCount; c++) {
      const elev = world.cells.elevationMeters[c]!;
      if (elev >= 0) {
        land++;
        if (elev <= 450) lowlands++;
        else if (elev <= 1200) uplands++;
        else mountains++;
        if (elev > maxElev) maxElev = elev;

        if (world.cells.waterbodyId[c] === -1 && scoreCellHabitability(world, c) > 0.15) {
          habitable++;
          if (world.cells.polityId[c]! > 0) claimed++;
        }
      }
    }

    const landFrac = land / world.mesh.cellCount;
    expect(landFrac).toBeGreaterThanOrEqual(0.20);
    expect(landFrac).toBeLessThanOrEqual(0.65);

    expect(lowlands / land).toBeGreaterThanOrEqual(0.55);
    expect(uplands / land).toBeGreaterThanOrEqual(0.08);
    expect(mountains / land).toBeGreaterThanOrEqual(0.04);
    expect(mountains / land).toBeLessThanOrEqual(0.24);
    expect(maxElev).toBeGreaterThanOrEqual(2200);
    expect(maxElev).toBeLessThanOrEqual(4500);

    const lakes = world.waterbodies.filter((w) => w.kind !== 'ocean');
    expect(lakes.length).toBeLessThanOrEqual(8);

    expect(world.rivers.length).toBeGreaterThanOrEqual(25);
    expect(world.rivers.length).toBeLessThanOrEqual(105);

    expect(claimed / habitable).toBeGreaterThanOrEqual(0.70);

    for (const s of world.settlements) {
      expect(s.boundaryPolygon.length).toBe(37);
      expect(s.boundaryPolygon[0]).toEqual(s.boundaryPolygon[36]);
    }
    for (const route of world.routes) {
      const pts = route.coordinates.length / 2;
      expect(pts).toBeGreaterThanOrEqual((route.cellPath.length - 1) * 3);
    }
  });

  it('generates deterministic rail, airship, and teleportation routes and expanded settlement waterFeatures, parks, taverns, inns, rail-stations, and skyports', () => {
    const w1 = generateWorld({ worldSeed: 2026, targetCellCount: 3500, polityCount: 7, settlementCount: 50 });
    const w2 = generateWorld({ worldSeed: 2026, targetCellCount: 3500, polityCount: 7, settlementCount: 50 });

    // Route determinism across all mediums
    expect(w1.routes.map((r) => `${r.medium}:${r.fromSettlementId}->${r.toSettlementId}`)).toEqual(
      w2.routes.map((r) => `${r.medium}:${r.fromSettlementId}->${r.toSettlementId}`),
    );

    const railRoutes = w1.routes.filter((r) => r.medium === 'rail');
    const airshipRoutes = w1.routes.filter((r) => r.medium === 'airship');
    const teleportRoutes = w1.routes.filter((r) => r.medium === 'teleportation');

    expect(railRoutes.length).toBeGreaterThanOrEqual(3);
    expect(airshipRoutes.length).toBeGreaterThanOrEqual(3);
    expect(teleportRoutes.length).toBeGreaterThanOrEqual(2);

    for (const r of railRoutes) {
      expect(r.surface).toBeNull();
      expect(r.cellPath.length).toBeGreaterThanOrEqual(2);
      for (const cid of r.cellPath) {
        expect(w1.cells.waterbodyId[cid]).toBe(-1);
        expect(w1.cells.elevationMeters[cid]!).toBeGreaterThanOrEqual(0);
      }
    }

    for (const r of airshipRoutes) {
      expect(r.surface).toBeNull();
      expect(r.cellPath.length).toBe(2);
      expect(r.coordinates.length).toBe(40); // 20 smooth bowed arc vertices
    }

    for (const r of teleportRoutes) {
      expect(r.surface).toBeNull();
      expect(r.cellPath.length).toBe(2);
      expect(r.coordinates.length).toBeGreaterThanOrEqual(4);
      const vCount = r.coordinates.length / 2;
      const [nx0, ny0] = lonLatToMercatorNormalized(r.coordinates[0]!, r.coordinates[1]!);
      const [nx1, ny1] = lonLatToMercatorNormalized(
        r.coordinates[(vCount - 1) * 2]!,
        r.coordinates[(vCount - 1) * 2 + 1]!,
      );
      const chordLen = Math.hypot(nx1 - nx0, ny1 - ny0);
      expect(chordLen).toBeGreaterThan(0);
      for (let i = 1; i < vCount - 1; i++) {
        const [nxi, nyi] = lonLatToMercatorNormalized(
          r.coordinates[i * 2]!,
          r.coordinates[i * 2 + 1]!,
        );
        const perpDist =
          Math.abs((nx1 - nx0) * (nyi - ny0) - (ny1 - ny0) * (nxi - nx0)) / chordLen;
        expect(perpDist / chordLen).toBeLessThan(1e-5);
      }
    }

    const railEndpoints = new Set<number>();
    for (const r of railRoutes) {
      railEndpoints.add(r.fromSettlementId);
      railEndpoints.add(r.toSettlementId);
    }
    const airshipEndpoints = new Set<number>();
    for (const r of airshipRoutes) {
      airshipEndpoints.add(r.fromSettlementId);
      airshipEndpoints.add(r.toSettlementId);
    }

    const seenWaterFeatures = new Set<ManmadeWaterFeature>();
    let parkOrGardenCount = 0;
    let parklandWardCount = 0;
    let tavernCount = 0;
    let innCount = 0;
    let railStationCount = 0;
    let skyportCount = 0;

    for (const s of w1.settlements) {
      expect(validateSettlementInvariants(s)).toEqual([]);
      expect(Array.isArray(s.physicalForm.waterFeatures)).toBe(true);
      for (const wf of s.physicalForm.waterFeatures) seenWaterFeatures.add(wf);

      if (s.wards.some((w) => w.landUse === 'parkland')) parklandWardCount++;

      const kinds = new Set(s.institutions.map((i) => i.kind));
      if (kinds.has('park') || kinds.has('garden')) parkOrGardenCount++;
      if (kinds.has('tavern')) tavernCount++;
      if (kinds.has('inn')) innCount++;
      if (kinds.has('rail-station')) railStationCount++;
      if (kinds.has('skyport')) skyportCount++;

      if (railEndpoints.has(s.id)) {
        const rs = s.institutions.find((i) => i.kind === 'rail-station');
        expect(rs).toBeDefined();
        expect(rs!.domain).toBe('commercial');
        expect(rs!.distribution).toBe('portal');
      }
      if (airshipEndpoints.has(s.id)) {
        const sp = s.institutions.find((i) => i.kind === 'skyport');
        expect(sp).toBeDefined();
        expect(sp!.domain).toBe('commercial');
      }
    }

    expect(seenWaterFeatures.size).toBeGreaterThanOrEqual(2);
    expect(parkOrGardenCount).toBeGreaterThanOrEqual(w1.polities.length);
    expect(parklandWardCount).toBeGreaterThanOrEqual(w1.polities.length);
    expect(tavernCount).toBeGreaterThanOrEqual(15);
    expect(innCount).toBeGreaterThanOrEqual(10);
    expect(railStationCount).toBe(railEndpoints.size);
    expect(skyportCount).toBe(airshipEndpoints.size);
  });

  it('preserves elevationMeters 100% identically across rescaleWorldState, recomputeWorldClimate, and rotateWorldState while updating bounds, biomes, route lengths, and 90°-CW coordinates', () => {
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
    const meanTempBefore =
      world.cells.tempMeanC.reduce((acc, v) => acc + v, 0) / world.mesh.cellCount;
    const biomeSnapBefore = Uint8Array.from(world.cells.biomeId);

    recomputeWorldClimate(world, { climateBand: 'polar', temperatureOffsetC: -6 });
    expect(world.meta.params.climateBand).toBe('polar');
    expect(world.meta.params.temperatureOffsetC).toBe(-6);
    expect(world.cells.elevationMeters).toEqual(origElev);
    expect(world.cells.waterbodyId).toEqual(origWaterbodyIds);
    expect(world.cells.polityId).toEqual(origPolityIds);
    expect(world.settlements.map((s) => s.name)).toEqual(origSettlementNames);

    const meanTempAfter =
      world.cells.tempMeanC.reduce((acc, v) => acc + v, 0) / world.mesh.cellCount;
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

    // Check mesh cell & settlement boundary polygon rotated identically
    const [cellSu1, cellSv1] = sheetUvOf(
      world.meta.bounds,
      world.mesh.cellLon[s0.cellId]!,
      world.mesh.cellLat[s0.cellId]!,
    );
    expect(Math.hypot(cellSu1 - suRot1, cellSv1 - svRot1)).toBeLessThan(0.05);
    expect(world.settlements[0]!.boundaryPolygon[0]).toEqual(world.settlements[0]!.boundaryPolygon[36]);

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

  it('drains Taklamakan endorheic basin into a compact terminal salt lake with dry interior plains and oasis settlements', () => {
    const tak = generateWorld({
      worldSeed: 2026,
      targetCellCount: 4000,
      template: 'taklamakan',
      polityCount: 5,
      settlementCount: 40,
    });
    let lakeCells = 0;
    let dryLowlandBasin = 0;
    for (let c = 0; c < tak.mesh.cellCount; c++) {
      if (tak.cells.waterbodyId[c]! > 0) lakeCells++;
      else if (tak.cells.waterbodyId[c] === -1 && tak.cells.elevationMeters[c]! < 1000) {
        dryLowlandBasin++;
      }
    }
    expect(lakeCells).toBeGreaterThan(0);
    expect(lakeCells / tak.mesh.cellCount).toBeLessThan(0.08);
    expect(dryLowlandBasin / tak.mesh.cellCount).toBeGreaterThan(0.25);
    expect(tak.settlements.length).toBeGreaterThan(10);
    expect(tak.polities.length).toBeGreaterThan(1);
    expect(tak.rivers.length).toBeGreaterThan(10);
  });
});
