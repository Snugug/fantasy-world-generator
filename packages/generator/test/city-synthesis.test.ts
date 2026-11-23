import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  CITY_METER_SCALE,
  localMetersToLonLat,
  lonLatToLocalMeters,
  resolveInstitutionLabel,
  resolveSettlementScaleBand,
  resolveStyleDefaultWallTopology,
  type ArchitecturalStyle,
  type Culture,
  type Settlement,
  type SettlementScaleBand,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, rescaleWorldState, synthesizeSettlementGeometry } from '../src/index.js';
import { buildCitySiteContext } from '../src/city/site-context.js';
import { CITY_STYLE_PROFILES } from '../src/city/style-profiles.js';
import { generateStreetNetwork } from '../src/city/street-networks.js';
import { createPrng, deriveSeed } from '@fantasy-maps/core';

function polygonAreaMeters(ring: Int16Array): number {
  const n = ring.length >>> 1;
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]! / CITY_METER_SCALE;
    const yi = ring[i * 2 + 1]! / CITY_METER_SCALE;
    const xj = ring[j * 2]! / CITY_METER_SCALE;
    const yj = ring[j * 2 + 1]! / CITY_METER_SCALE;
    area += xj * yi - xi * yj;
  }
  return Math.abs(area) * 0.5;
}

function pointInLonLatRing(lon: number, lat: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function ringCentroidMeters(ring: Int16Array): [number, number] {
  const n = ring.length >>> 1;
  if (n === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += ring[i * 2]! / CITY_METER_SCALE;
    sy += ring[i * 2 + 1]! / CITY_METER_SCALE;
  }
  return [sx / n, sy / n];
}

function makeScaledTestState(
  baseWorld: WorldState,
  baseSettlement: Settlement,
  style: ArchitecturalStyle,
  scaleBand: SettlementScaleBand,
  options: {
    administrativeTier?: Settlement['administrativeTier'];
    terrainFeatures?: Settlement['physicalForm']['terrainFeatures'];
    waterFeatures?: Settlement['physicalForm']['waterFeatures'];
  } = {},
): { state: WorldState; settlement: Settlement } {
  const popByBand: Record<SettlementScaleBand, number> = {
    village: 900,
    town: 5_200,
    city: 16_000,
    metropolis: 36_000,
  };
  const tier =
    options.administrativeTier ??
    (scaleBand === 'metropolis'
      ? 'capital'
      : scaleBand === 'city'
        ? 'provincial'
        : scaleBand === 'town'
          ? 'municipal'
          : 'none');
  const pop = popByBand[scaleBand];
  const terrainFeatures = options.terrainFeatures ?? baseSettlement.physicalForm.terrainFeatures;
  const waterFeatures = options.waterFeatures ?? baseSettlement.physicalForm.waterFeatures;
  const wallTopology = resolveStyleDefaultWallTopology(style, scaleBand, {
    administrativeTier: tier,
    inequality: 0.45,
    hasBluffs: terrainFeatures.includes('bluffs'),
  });

  // Scale base boundaryPolygon smoothly by expected population radius vs base population
  const radiusFactor = Math.sqrt(Math.max(500, pop) / Math.max(500, baseSettlement.population));
  const scaledBoundary: Array<[number, number]> = baseSettlement.boundaryPolygon.map(([lon, lat]) => [
    baseSettlement.lon + (lon - baseSettlement.lon) * Math.max(0.25, Math.min(2.4, radiusFactor)),
    baseSettlement.lat + (lat - baseSettlement.lat) * Math.max(0.25, Math.min(2.4, radiusFactor)),
  ]);

  const cultureId = 900 + ARCHITECTURAL_STYLES.indexOf(style);
  const testCulture: Culture = {
    id: cultureId,
    name: `Test ${style}`,
    namebaseId: 'classical-latin',
    architecturalStyle: style,
    cultureType: 'generic',
    expansionism: 1.0,
    colorHex: '#886644',
    originCellId: baseSettlement.cellId,
    pinned: false,
  };

  const settlement: Settlement = {
    ...baseSettlement,
    cultureId,
    population: pop,
    administrativeTier: tier,
    boundaryPolygon: scaledBoundary,
    physicalForm: {
      wallTopology,
      terrainFeatures: [...terrainFeatures],
      waterFeatures: [...waterFeatures],
    },
    realizedGeometry: null,
  };

  const state: WorldState = {
    ...baseWorld,
    cultures: [...baseWorld.cultures, testCulture],
    settlements: baseWorld.settlements.map((s) => (s.id === settlement.id ? settlement : s)),
  };

  return { state, settlement };
}

describe('Procedural Street-Level City Synthesizer (27 Styles × 4 Scale Bands)', () => {
  const baseWorld = generateWorld({
    worldSeed: 2026,
    targetCellCount: 2500,
    polityCount: 5,
    settlementCount: 30,
  });
  const inlandSettlement =
    baseWorld.settlements.find((s) => !s.physicalForm.terrainFeatures.includes('harbor')) ??
    baseWorld.settlements[0]!;
  const coastalSettlement =
    baseWorld.settlements.find((s) => s.physicalForm.terrainFeatures.includes('harbor')) ??
    baseWorld.settlements[0]!;

  it('keeps realizedGeometry null during generateWorld and synthesizes deterministically', () => {
    for (const s of baseWorld.settlements) {
      expect(s.realizedGeometry).toBeNull();
    }
    const a = synthesizeSettlementGeometry(baseWorld, inlandSettlement);
    const b = synthesizeSettlementGeometry(baseWorld, inlandSettlement);
    expect(a.version).toBe(1);
    expect(Array.from(a.buildings[0]!.ring)).toEqual(Array.from(b.buildings[0]!.ring));
    expect(a.landmarks.map((l) => l.localizedLabel)).toEqual(b.landmarks.map((l) => l.localizedLabel));
    expect(a.streets.length).toBe(b.streets.length);
  });

  it('synthesizes all 27 architectural styles across all 4 scale bands with non-degenerate rings and monotonic counts', () => {
    const bandCounts: Record<SettlementScaleBand, [number, number]> = {
      village: [30, 80],
      town: [120, 350],
      city: [400, 900],
      metropolis: [900, 1800],
    };

    for (let idx = 0; idx < ARCHITECTURAL_STYLES.length; idx++) {
      const style = ARCHITECTURAL_STYLES[idx]!;
      let prevBuildings = 0;

      for (const band of ['village', 'town', 'city', 'metropolis'] as const) {
        const { state, settlement } = makeScaledTestState(baseWorld, inlandSettlement, style, band);
        const geom = synthesizeSettlementGeometry(state, settlement);

        expect(geom.style).toBe(style);
        expect(geom.styleIndex).toBe(idx);
        expect(geom.scaleBand).toBe(resolveSettlementScaleBand(settlement.population, settlement.administrativeTier));
        expect(geom.boundsMeters[0]).toBeLessThan(geom.boundsMeters[2]);
        expect(geom.boundsMeters[1]).toBeLessThan(geom.boundsMeters[3]);

        expect(geom.wards.length).toBe(settlement.wards.length);
        for (const w of geom.wards) {
          expect(w.ring.length).toBeGreaterThanOrEqual(6);
          expect(polygonAreaMeters(w.ring)).toBeGreaterThan(10);
        }
        for (const g of geom.groundAreas) {
          expect(g.ring.length).toBeGreaterThanOrEqual(6);
          expect(polygonAreaMeters(g.ring)).toBeGreaterThan(1);
        }
        for (const wa of geom.waterAreas) {
          expect(wa.ring.length).toBeGreaterThanOrEqual(6);
          expect(polygonAreaMeters(wa.ring)).toBeGreaterThan(1);
        }
        for (const fn of geom.fortNodes) {
          expect(fn.ring.length).toBeGreaterThanOrEqual(6);
          expect(polygonAreaMeters(fn.ring)).toBeGreaterThan(1);
        }
        for (const b of geom.buildings) {
          expect(b.ring.length).toBeGreaterThanOrEqual(6);
          expect(polygonAreaMeters(b.ring)).toBeGreaterThan(1);
        }
        expect(geom.landmarks.length).toBeGreaterThanOrEqual(settlement.institutions.length);
        for (const lm of geom.landmarks) {
          expect(lm.localizedLabel).toBe(resolveInstitutionLabel(lm.kind, style, lm.scale));
          expect(lm.parts.length).toBeGreaterThanOrEqual(1);
          for (const part of lm.parts) {
            expect(part.ring.length).toBeGreaterThanOrEqual(6);
            expect(polygonAreaMeters(part.ring)).toBeGreaterThan(1);
          }
        }

        const [minB, maxB] = bandCounts[band];
        expect(geom.buildings.length).toBeGreaterThanOrEqual(minB);
        expect(geom.buildings.length).toBeLessThanOrEqual(maxB);
        expect(geom.buildings.length).toBeGreaterThan(prevBuildings);
        prevBuildings = geom.buildings.length;
        expect(geom.streets.length).toBeGreaterThan(0);
      }
    }
  });

  it('enforces fortification rules for villages, always-unwalled traditions, and nomadic capitals', () => {
    for (const style of ARCHITECTURAL_STYLES) {
      const { state, settlement } = makeScaledTestState(baseWorld, inlandSettlement, style, 'village');
      const geom = synthesizeSettlementGeometry(state, settlement);
      expect(geom.walls.length).toBe(0);
      expect(geom.fortNodes.length).toBe(0);
    }

    for (const unwalledStyle of [
      'maya',
      'polynesian',
      'hillside-burrow',
      'sylvan-canopy',
      'naga-amphibious',
    ] as const) {
      const { state, settlement } = makeScaledTestState(baseWorld, inlandSettlement, unwalledStyle, 'metropolis');
      const geom = synthesizeSettlementGeometry(state, settlement);
      expect(geom.walls.length).toBe(0);
      expect(geom.fortNodes.length).toBe(0);
    }

    const nomadicTown = makeScaledTestState(baseWorld, inlandSettlement, 'nomadic', 'city', {
      administrativeTier: 'provincial',
    });
    const nomadicTownGeom = synthesizeSettlementGeometry(nomadicTown.state, nomadicTown.settlement);
    expect(nomadicTownGeom.walls.length).toBe(0);
    expect(nomadicTownGeom.buildings.some((b) => b.kind === 'tent')).toBe(true);

    const nomadicCap = makeScaledTestState(baseWorld, inlandSettlement, 'nomadic', 'metropolis', {
      administrativeTier: 'capital',
    });
    const nomadicCapGeom = synthesizeSettlementGeometry(nomadicCap.state, nomadicCap.settlement);
    expect(nomadicCapGeom.walls.length).toBeGreaterThan(0);

    const walledMetro = makeScaledTestState(baseWorld, inlandSettlement, 'medieval-european', 'metropolis');
    const walledMetroGeom = synthesizeSettlementGeometry(walledMetro.state, walledMetro.settlement);
    expect(walledMetroGeom.walls.length).toBeGreaterThan(0);
    expect(walledMetroGeom.fortNodes.length).toBeGreaterThan(0);
  });

  it('clips standard dry-land buildings outside ocean polygons while allowing naga-amphibious shoreline straddling', () => {
    const landmassRings = baseWorld.landmassPolygons;

    if (landmassRings.length > 0) {
      const dryTest = makeScaledTestState(baseWorld, coastalSettlement, 'greco-roman', 'city');
      const dryGeom = synthesizeSettlementGeometry(dryTest.state, dryTest.settlement);
      const residential = dryGeom.buildings.filter((b) => b.kind === 'residential');
      expect(residential.length).toBeGreaterThan(0);
      for (const b of residential) {
        const [cx, cy] = ringCentroidMeters(b.ring);
        const lon =
          dryTest.settlement.lon +
          (cx / (6_371_008.8 * Math.max(1e-6, Math.cos((dryTest.settlement.lat * Math.PI) / 180)))) *
            (180 / Math.PI);
        const lat = dryTest.settlement.lat + (cy / 6_371_008.8) * (180 / Math.PI);
        let landCount = 0;
        for (const ring of landmassRings) {
          if (pointInLonLatRing(lon, lat, ring)) landCount++;
        }
        expect(landCount % 2).toBe(1);
      }
    }

    const nagaTest = makeScaledTestState(baseWorld, coastalSettlement, 'naga-amphibious', 'city');
    const nagaGeom = synthesizeSettlementGeometry(nagaTest.state, nagaTest.settlement);
    expect(nagaGeom.waterAreas.length).toBeGreaterThan(0);
  });

  it('gates central-mexican chinampa canals strictly on wetland/canal sites and generates subterranean corridors for subsurface styles', () => {
    const wetAztec = makeScaledTestState(baseWorld, inlandSettlement, 'central-mexican', 'city', {
      terrainFeatures: ['canals', 'river-crossing'],
      waterFeatures: ['canal'],
    });
    const wetGeom = synthesizeSettlementGeometry(wetAztec.state, wetAztec.settlement);
    expect(wetGeom.waterAreas.some((w) => w.kind === 'canal')).toBe(true);

    const dryAztec = makeScaledTestState(baseWorld, inlandSettlement, 'central-mexican', 'city', {
      terrainFeatures: ['bluffs'],
      waterFeatures: [],
    });
    const dryGeom = synthesizeSettlementGeometry(dryAztec.state, dryAztec.settlement);
    expect(dryGeom.waterAreas.some((w) => w.kind === 'canal')).toBe(false);

    for (const subStyle of [
      'subterranean-hold',
      'puebloan',
      'hillside-burrow',
      'insectoid-hive',
      'clockwork-automaton',
    ] as const) {
      const subTest = makeScaledTestState(baseWorld, inlandSettlement, subStyle, 'city');
      const subGeom = synthesizeSettlementGeometry(subTest.state, subTest.settlement);
      const hasSubStreet = subGeom.streets.some((st) => st.tier === 'subterranean');
      const hasSubPart = subGeom.landmarks.some((lm) =>
        lm.parts.some((pt) => pt.role === 'subterranean'),
      );
      expect(hasSubStreet || hasSubPart).toBe(true);
    }
  });

  it('honors footprintScaleMultiplier ordering, rail-station alignment, and synthesis performance budgets', () => {
    const burrow = makeScaledTestState(baseWorld, inlandSettlement, 'hillside-burrow', 'city');
    const roman = makeScaledTestState(baseWorld, inlandSettlement, 'greco-roman', 'city');
    const cyclopean = makeScaledTestState(baseWorld, inlandSettlement, 'cyclopean-primordial', 'city');

    const gBurrow = synthesizeSettlementGeometry(burrow.state, burrow.settlement);
    const gRoman = synthesizeSettlementGeometry(roman.state, roman.settlement);
    const gCyclopean = synthesizeSettlementGeometry(cyclopean.state, cyclopean.settlement);

    const span = (b: [number, number, number, number]) => Math.hypot(b[2] - b[0], b[3] - b[1]);
    expect(span(gCyclopean.boundsMeters)).toBeGreaterThan(span(gRoman.boundsMeters) * 2.0);
    expect(span(gRoman.boundsMeters)).toBeGreaterThan(span(gBurrow.boundsMeters) * 1.15);

    const railSettlement = baseWorld.settlements.find((s) =>
      s.institutions.some((i) => i.kind === 'rail-station'),
    );
    if (railSettlement) {
      const railGeom = synthesizeSettlementGeometry(baseWorld, railSettlement);
      expect(railGeom.landmarks.some((l) => l.kind === 'rail-station')).toBe(true);
      expect(railGeom.streets.some((st) => st.tier === 'rail-spur')).toBe(true);
    }

    // Performance budget verification after JIT warmup (median across 3 warmed runs avoids parallel-worker scheduler spikes)
    const villageTest = makeScaledTestState(baseWorld, inlandSettlement, 'medieval-european', 'village');
    const metroTest = makeScaledTestState(baseWorld, inlandSettlement, 'medieval-european', 'metropolis');
    for (let w = 0; w < 2; w++) {
      synthesizeSettlementGeometry(villageTest.state, villageTest.settlement);
      synthesizeSettlementGeometry(metroTest.state, metroTest.settlement);
    }

    const measureMedian = (fn: () => void): number => {
      const samples: number[] = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        fn();
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      return samples[1]!;
    };

    const villageMs = measureMedian(() => synthesizeSettlementGeometry(villageTest.state, villageTest.settlement));
    const metroMs = measureMedian(() => synthesizeSettlementGeometry(metroTest.state, metroTest.settlement));

    expect(villageMs).toBeLessThan(3);
    expect(metroMs).toBeLessThan(15);
  });

  it('clears unpinned realizedGeometry during remapWorldGeometry on rescaleWorldState', () => {
    const cloned = structuredClone(baseWorld);
    const s = cloned.settlements[0]!;
    s.realizedGeometry = synthesizeSettlementGeometry(cloned, s);
    expect(s.realizedGeometry).not.toBeNull();
    rescaleWorldState(cloned, 2400);
    expect(cloned.settlements[0]!.realizedGeometry).toBeNull();
  });

  it('clips long-vertex rivers into city streets/bridges, extends ocean harbors with water-facing piers, and distinguishes through-rail vs terminus stations', () => {
    // 1. River with endpoints > 2.5km outside settlement center still clips cleanly via Liang-Barsky
    const { state: riverBaseState, settlement: riverTown } = makeScaledTestState(
      baseWorld,
      inlandSettlement,
      'medieval-european',
      'city',
      { terrainFeatures: ['river-crossing'], waterFeatures: ['canal'] },
    );
    const [r0Lon, r0Lat] = localMetersToLonLat(riverTown.lon, riverTown.lat, -3200, -150, riverBaseState.meta.planetRadiusMeters);
    const [r1Lon, r1Lat] = localMetersToLonLat(riverTown.lon, riverTown.lat, 3200, 150, riverBaseState.meta.planetRadiusMeters);
    const riverState: WorldState = {
      ...riverBaseState,
      rivers: [
        {
          id: 9999,
          name: 'Test Reach River',
          coordinates: new Float32Array([r0Lon, r0Lat, riverTown.lon, riverTown.lat, r1Lon, r1Lat]),
          dischargeAtVertex: new Float32Array([28, 28, 28]),
          cellIds: new Uint32Array([riverTown.cellId]),
        },
      ],
    };
    const rCtx = buildCitySiteContext(riverState, riverTown);
    expect(rCtx.localRiverRuns.length).toBeGreaterThan(0);
    expect(rCtx.isInRiver(0, 0)).toBe(true);
    expect(rCtx.isInWater(rCtx.center[0], rCtx.center[1])).toBe(false);

    const rGeom = synthesizeSettlementGeometry(riverState, riverTown);
    expect(rGeom.streets.some((st) => st.tier === 'bridge')).toBe(true);
    for (const b of rGeom.buildings) {
      const [bx, by] = ringCentroidMeters(b.ring);
      expect(rCtx.isInRiver(bx, by)).toBe(false);
    }

    // 2. Ocean harbor extensions produce quay waterAreas + water-facing piers/harbor landmarks
    const harborTarget = baseWorld.settlements.find((s) => s.physicalForm.terrainFeatures.includes('harbor'));
    if (harborTarget) {
      const hCtx = buildCitySiteContext(baseWorld, harborTarget);
      expect(hCtx.harborWaterfront).not.toBeNull();
      const hGeom = synthesizeSettlementGeometry(baseWorld, harborTarget);
      if (hCtx.harborWaterfront!.isOcean) {
        expect(hGeom.waterAreas.some((w) => w.kind === 'quay')).toBe(true);
      }
      const harborLm = hGeom.landmarks.find((lm) => lm.kind === 'harbor' || lm.kind === 'naval-yard');
      if (harborLm && hCtx.harborWaterfront) {
        const mainPart = harborLm.parts.find((p) => p.role === 'main');
        const wingPart = harborLm.parts.find((p) => p.role === 'wing');
        if (mainPart && wingPart) {
          const [mx, my] = ringCentroidMeters(mainPart.ring);
          const [wx, wy] = ringCentroidMeters(wingPart.ring);
          const [nx, ny] = hCtx.harborWaterfront.waterNormal;
          expect((wx - mx) * nx + (wy - my) * ny).toBeGreaterThan(0);
        }
      }
    }

    // 3. Through-rail vs terminus detection and flanking rail-station placement
    const { state: railBase, settlement: railTown } = makeScaledTestState(
      baseWorld,
      inlandSettlement,
      'greco-roman',
      'city',
    );
    const [wLon, wLat] = localMetersToLonLat(railTown.lon, railTown.lat, -3000, -80, railBase.meta.planetRadiusMeters);
    const [eLon, eLat] = localMetersToLonLat(railTown.lon, railTown.lat, 3000, 80, railBase.meta.planetRadiusMeters);
    const [mLon, mLat] = localMetersToLonLat(railTown.lon, railTown.lat, 120, 40, railBase.meta.planetRadiusMeters);

    const makeRail = (id: number, fromId: number, toId: number, pts: number[]) => ({
      id,
      medium: 'rail' as const,
      surface: null,
      fromSettlementId: fromId,
      toSettlementId: toId,
      coordinates: new Float32Array(pts),
      cellPath: [railTown.cellId],
      traffic: { trade: 0.4, administrative: 0.2, pilgrimage: 0, military: 0 },
    });

    const termState: WorldState = {
      ...railBase,
      settlements: railBase.settlements.map((s) =>
        s.id === railTown.id
          ? {
              ...s,
              institutions: [
                ...s.institutions,
                {
                  id: 'rail-st-test',
                  kind: 'rail-station' as const,
                  domain: 'commercial' as const,
                  scale: 'major' as const,
                  anchoredWardId: s.wards[0]?.id,
                  distribution: 'portal' as const,
                },
              ],
            }
          : s,
      ),
      routes: [makeRail(8001, railTown.id, 999999, [mLon, mLat, eLon, eLat])],
      // The routes here are the test's own, so the world's train services (which name stations of the
      // network it replaces) go with them.
      railServices: [],
    };
    const termCtx = buildCitySiteContext(termState, termState.settlements.find((s) => s.id === railTown.id)!);
    expect(termCtx.railStationMode).toBe('terminus');

    const thruState: WorldState = {
      ...termState,
      routes: [
        makeRail(8001, railTown.id, 999998, [mLon, mLat, eLon, eLat]),
        makeRail(8002, railTown.id, 999999, [mLon, mLat, wLon, wLat]),
      ],
    };
    const thruSettlement = thruState.settlements.find((s) => s.id === railTown.id)!;
    const thruCtx = buildCitySiteContext(thruState, thruSettlement);
    expect(thruCtx.railStationMode).toBe('through');
    const thruStreets = generateStreetNetwork(
      thruCtx,
      CITY_STYLE_PROFILES[thruCtx.style],
      createPrng(deriveSeed(thruSettlement.citySeed, 'micro-geometry:streets')),
    );
    expect(thruStreets.railAnchor?.isThrough).toBe(true);
    const thruGeom = synthesizeSettlementGeometry(thruState, thruSettlement);
    const stationLm = thruGeom.landmarks.find((lm) => lm.kind === 'rail-station');
    expect(stationLm).toBeDefined();
    expect(Math.hypot(stationLm!.centroid[0] - thruStreets.railAnchor!.pos[0], stationLm!.centroid[1] - thruStreets.railAnchor!.pos[1])).toBeGreaterThanOrEqual(8);
  });

  it('keeps naga-amphibious streets out of ocean water, snaps bridges flush to roads, and separates transit hubs from (0,0)', () => {
    // 1. Coastal naga-amphibious city must never emit streets or buildings inside ocean/lake water
    const nagaCoastal = makeScaledTestState(baseWorld, coastalSettlement, 'naga-amphibious', 'metropolis', {
      terrainFeatures: ['harbor', 'river-crossing'],
    });
    const nagaCtx = buildCitySiteContext(nagaCoastal.state, nagaCoastal.settlement);
    const nagaGeom = synthesizeSettlementGeometry(nagaCoastal.state, nagaCoastal.settlement);
    for (const st of nagaGeom.streets) {
      if (st.tier === 'bridge' || st.tier === 'canopy-walk') continue;
      for (let i = 0; i + 1 < st.coords.length; i += 2) {
        const x = st.coords[i]! / CITY_METER_SCALE;
        const y = st.coords[i + 1]! / CITY_METER_SCALE;
        expect(nagaCtx.isInOceanOrLake(x, y)).toBe(false);
      }
    }

    // 2. Every river bridge must align flush at BOTH abutments with actual rendered road endpoints
    const { state: rivStateBase, settlement: rivTown } = makeScaledTestState(
      baseWorld,
      inlandSettlement,
      'medieval-european',
      'city',
    );
    const [rLon0, rLat0] = localMetersToLonLat(rivTown.lon, rivTown.lat, -3000, -180, rivStateBase.meta.planetRadiusMeters);
    const [rLon1, rLat1] = localMetersToLonLat(rivTown.lon, rivTown.lat, 3000, 180, rivStateBase.meta.planetRadiusMeters);
    const rivWorld: WorldState = {
      ...rivStateBase,
      rivers: [
        {
          id: 9901,
          name: 'Bridge Test River',
          coordinates: new Float32Array([rLon0, rLat0, rLon1, rLat1]),
          dischargeAtVertex: new Float32Array([14, 14]),
          parentRiverId: null,
          basinId: 1,
        },
      ],
    };
    const rivGeom = synthesizeSettlementGeometry(rivWorld, rivTown);
    const bridges = rivGeom.streets.filter((s) => s.tier === 'bridge');
    const roadEndpoints: Array<[number, number]> = [];
    for (const s of rivGeom.streets) {
      if (s.tier !== 'arterial' && s.tier !== 'secondary' && s.tier !== 'causeway') continue;
      const n = s.coords.length >>> 1;
      if (n < 2) continue;
      roadEndpoints.push([s.coords[0]! / CITY_METER_SCALE, s.coords[1]! / CITY_METER_SCALE]);
      roadEndpoints.push([s.coords[(n - 1) * 2]! / CITY_METER_SCALE, s.coords[(n - 1) * 2 + 1]! / CITY_METER_SCALE]);
    }
    expect(bridges.length).toBeGreaterThan(0);
    for (const br of bridges) {
      const n = br.coords.length >>> 1;
      const p0: [number, number] = [br.coords[0]! / CITY_METER_SCALE, br.coords[1]! / CITY_METER_SCALE];
      const p1: [number, number] = [br.coords[(n - 1) * 2]! / CITY_METER_SCALE, br.coords[(n - 1) * 2 + 1]! / CITY_METER_SCALE];
      const minD0 = Math.min(...roadEndpoints.map((e) => Math.hypot(e[0] - p0[0], e[1] - p0[1])));
      const minD1 = Math.min(...roadEndpoints.map((e) => Math.hypot(e[0] - p1[0], e[1] - p1[1])));
      expect(minD0).toBeLessThan(8);
      expect(minD1).toBeLessThan(8);
    }

    // 3. Distinct non-singularity transit hubs (rail, skyport, teleportation) offset away from (0, 0) & each other
    const hubBase = makeScaledTestState(baseWorld, inlandSettlement, 'greco-roman', 'metropolis');
    const hubTown: Settlement = {
      ...hubBase.settlement,
      institutions: [
        ...hubBase.settlement.institutions,
        { id: 'hub-rail', kind: 'rail-station', domain: 'commercial', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal' },
        { id: 'hub-sky', kind: 'skyport', domain: 'commercial', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal' },
        { id: 'hub-tele', kind: 'teleportation-circle', domain: 'arcane', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal' },
      ],
    };
    const hubState: WorldState = {
      ...hubBase.state,
      settlements: hubBase.state.settlements.map((s) => (s.id === hubTown.id ? hubTown : s)),
    };
    const hubGeom = synthesizeSettlementGeometry(hubState, hubTown);
    const hubs = hubGeom.transitHubs;
    expect(hubs).toBeDefined();
    expect(hubs!.railHubMeters).not.toBeNull();
    expect(hubs!.skyportHubMeters).not.toBeNull();
    expect(hubs!.teleportHubMeters).not.toBeNull();
    for (const h of [hubs!.railHubMeters!, hubs!.skyportHubMeters!, hubs!.teleportHubMeters!]) {
      expect(Math.hypot(h[0], h[1])).toBeGreaterThan(60);
    }
    expect(Math.hypot(hubs!.railHubMeters![0] - hubs!.skyportHubMeters![0], hubs!.railHubMeters![1] - hubs!.skyportHubMeters![1])).toBeGreaterThan(80);
    expect(Math.hypot(hubs!.railHubMeters![0] - hubs!.teleportHubMeters![0], hubs!.railHubMeters![1] - hubs!.teleportHubMeters![1])).toBeGreaterThan(80);
    expect(Math.hypot(hubs!.skyportHubMeters![0] - hubs!.teleportHubMeters![0], hubs!.skyportHubMeters![1] - hubs!.teleportHubMeters![1])).toBeGreaterThan(80);
  });

  it('populates buildings inside moated cities, routes rectangular-grid hubs orthogonally, and keeps all baseWorld settlements clean', () => {
    // 1. Moated dry inland cities MUST populate buildings INSIDE the moat's inner hole (Halzburzburi regression)
    const moated = makeScaledTestState(baseWorld, inlandSettlement, 'medieval-european', 'city', {
      terrainFeatures: [],
      waterFeatures: ['moat', 'reservoir'],
    });
    const moatedDryState: WorldState = { ...moated.state, rivers: [] };
    const moatGeom = synthesizeSettlementGeometry(moatedDryState, moated.settlement);
    const moatArea = moatGeom.waterAreas.find((w) => w.kind === 'moat');
    expect(moatArea).toBeDefined();
    expect(moatArea!.holes?.length).toBeGreaterThan(0);
    const moatInnerHole = moatArea!.holes![0]!;
    const pointInQuantRing = (x: number, y: number, ring: Int16Array): boolean => {
      const n = ring.length >>> 1;
      let inside = false;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = ring[i * 2]! / CITY_METER_SCALE;
        const yi = ring[i * 2 + 1]! / CITY_METER_SCALE;
        const xj = ring[j * 2]! / CITY_METER_SCALE;
        const yj = ring[j * 2 + 1]! / CITY_METER_SCALE;
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    let insideMoatCount = 0;
    for (const b of moatGeom.buildings) {
      const [bx, by] = ringCentroidMeters(b.ring);
      if (pointInQuantRing(bx, by, moatInnerHole)) insideMoatCount++;
    }
    expect(insideMoatCount).toBeGreaterThan(moatGeom.buildings.length * 0.65);

    // 2. East-Asian river-bisected capital (Wuwei regression): dry civic center + orthogonal grid hub routing
    const wuweiLike = makeScaledTestState(baseWorld, inlandSettlement, 'east-asian', 'metropolis', {
      terrainFeatures: ['river-crossing'],
    });
    const [r0Lon, r0Lat] = localMetersToLonLat(wuweiLike.settlement.lon, wuweiLike.settlement.lat, -3000, -400, wuweiLike.state.meta.planetRadiusMeters);
    const [r1Lon, r1Lat] = localMetersToLonLat(wuweiLike.settlement.lon, wuweiLike.settlement.lat, 3000, 400, wuweiLike.state.meta.planetRadiusMeters);
    const wuweiTown: Settlement = {
      ...wuweiLike.settlement,
      institutions: [
        ...wuweiLike.settlement.institutions,
        { id: 'w-rail', kind: 'rail-station', domain: 'commercial', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal' },
        { id: 'w-sky', kind: 'skyport', domain: 'commercial', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal' },
        { id: 'w-tele', kind: 'teleportation-circle', domain: 'arcane', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal' },
      ],
    };
    const wuweiState: WorldState = {
      ...wuweiLike.state,
      settlements: wuweiLike.state.settlements.map((s) => (s.id === wuweiTown.id ? wuweiTown : s)),
      rivers: [
        {
          id: 9902,
          name: 'Wuwei Test River',
          coordinates: new Float32Array([r0Lon, r0Lat, wuweiTown.lon, wuweiTown.lat, r1Lon, r1Lat]),
          dischargeAtVertex: new Float32Array([32, 32, 32]),
          parentRiverId: null,
          basinId: 1,
        },
      ],
    };
    const wCtx = buildCitySiteContext(wuweiState, wuweiTown);
    expect(wCtx.isInRiver(wCtx.center[0], wCtx.center[1], 18)).toBe(false);
    const wGeom = synthesizeSettlementGeometry(wuweiState, wuweiTown);
    expect(wGeom.buildings.length).toBeGreaterThanOrEqual(900);
    expect(wGeom.streets.some((s) => s.tier === 'bridge')).toBe(true);

    // 3. Xianxia crag-bridge-network (Tianming regression): inner octagonal ring encircles center with no center pinch
    const xianxia = makeScaledTestState(baseWorld, inlandSettlement, 'xianxia-celestial', 'metropolis');
    const xCtx = buildCitySiteContext(xianxia.state, xianxia.settlement);
    const xGeom = synthesizeSettlementGeometry(xianxia.state, xianxia.settlement);
    for (const st of xGeom.streets) {
      if (st.tier !== 'bridge') continue;
      for (let i = 0; i + 1 < st.coords.length; i += 2) {
        const dCenter = Math.hypot(st.coords[i]! / CITY_METER_SCALE - xCtx.center[0], st.coords[i + 1]! / CITY_METER_SCALE - xCtx.center[1]);
        expect(dCenter).toBeGreaterThan(35);
      }
    }

    // 4. Full sweep across ALL settlements in baseWorld: 0 ocean street verts, 0 wet centers, >0 buildings
    for (const s of baseWorld.settlements) {
      const ctx = buildCitySiteContext(baseWorld, s);
      const geom = synthesizeSettlementGeometry(baseWorld, s);
      expect(geom.buildings.length).toBeGreaterThan(0);
      expect(ctx.isInOceanOrLake(ctx.center[0], ctx.center[1])).toBe(false);
      expect(ctx.isInRiver(ctx.center[0], ctx.center[1], 4)).toBe(false);
      for (const st of geom.streets) {
        if (st.tier === 'bridge' || st.tier === 'canopy-walk' || st.tier === 'subterranean') continue;
        for (let i = 0; i + 1 < st.coords.length; i += 2) {
          expect(ctx.isInOceanOrLake(st.coords[i]! / CITY_METER_SCALE, st.coords[i + 1]! / CITY_METER_SCALE)).toBe(false);
        }
      }
    }
  });

  it('enforces rail eminent domain, adds dry trackside vegetation, and builds a monumental central station where multiple lines meet', () => {
    const { state: baseSt, settlement: railCity } = makeScaledTestState(
      baseWorld,
      inlandSettlement,
      'medieval-european',
      'metropolis',
    );
    const rM = baseSt.meta.planetRadiusMeters;
    const [mLon, mLat] = [railCity.lon, railCity.lat];
    const [eLon, eLat] = localMetersToLonLat(mLon, mLat, 3500, 120, rM);
    const [wLon, wLat] = localMetersToLonLat(mLon, mLat, -3500, -120, rM);
    const [nLon, nLat] = localMetersToLonLat(mLon, mLat, 160, 3500, rM);
    const makeRail = (id: number, fromId: number, toId: number, coords: number[]) => ({
      id,
      fromSettlementId: fromId,
      toSettlementId: toId,
      medium: 'rail' as const,
      surface: 'rail' as const,
      kind: 'rail' as const,
      cellPath: [railCity.cellId],
      coordinates: new Float32Array(coords),
      lengthMeters: 3500,
      effectiveCost: 100,
      capacity: 100,
      traffic: 50,
    });

    const withRailInst = baseSt.settlements.map((s) =>
      s.id === railCity.id
        ? {
            ...s,
            institutions: [
              ...s.institutions,
              {
                id: 'rail-st-multi',
                kind: 'rail-station' as const,
                domain: 'commercial' as const,
                scale: 'major' as const,
                anchoredWardId: s.wards[0]?.id,
                distribution: 'portal' as const,
              },
            ],
          }
        : s,
    );

    // A) Single through-line (2 opposite branches, 0 railServices) -> 'through'
    const throughState: WorldState = {
      ...baseSt,
      settlements: withRailInst,
      railServices: [],
      routes: [
        makeRail(8101, railCity.id, 999991, [mLon, mLat, eLon, eLat]),
        makeRail(8102, railCity.id, 999992, [mLon, mLat, wLon, wLat]),
      ],
    };
    const throughSettlement = throughState.settlements.find((s) => s.id === railCity.id)!;
    const throughGeom = synthesizeSettlementGeometry(throughState, throughSettlement);
    const throughLm = throughGeom.landmarks.find((lm) => lm.kind === 'rail-station')!;
    const throughArea =
      (throughLm.boundsMeters[2] - throughLm.boundsMeters[0]) *
      (throughLm.boundsMeters[3] - throughLm.boundsMeters[1]);

    // B) Multi-line junction (3 distinct branches + 2 calling services) -> 'central' Grand Central Station
    const centralState: WorldState = {
      ...baseSt,
      settlements: withRailInst,
      routes: [
        makeRail(8101, railCity.id, 999991, [mLon, mLat, eLon, eLat]),
        makeRail(8102, railCity.id, 999992, [mLon, mLat, wLon, wLat]),
        makeRail(8103, railCity.id, 999993, [mLon, mLat, nLon, nLat]),
      ],
      railServices: [
        {
          id: 1,
          name: 'East-West Express',
          kind: 'express',
          routeIds: [8101, 8102],
          stationIds: [999992, railCity.id, 999991],
          color: '#d9534f',
        } as unknown as NonNullable<WorldState['railServices']>[number],
        {
          id: 2,
          name: 'Northern Mainline',
          kind: 'regional',
          routeIds: [8103],
          stationIds: [railCity.id, 999993],
          color: '#337ab7',
        } as unknown as NonNullable<WorldState['railServices']>[number],
      ],
    };
    const centralSettlement = centralState.settlements.find((s) => s.id === railCity.id)!;
    const centralCtx = buildCitySiteContext(centralState, centralSettlement);
    expect(centralCtx.railStationMode).toBe('central');
    expect(centralCtx.railBranchCount).toBe(3);
    expect(centralCtx.railServiceCount).toBe(2);
    expect(centralCtx.deflectedRailCorridors.length).toBe(3);

    const centralGeom = synthesizeSettlementGeometry(centralState, centralSettlement);
    const centralLm = centralGeom.landmarks.find((lm) => lm.kind === 'rail-station')!;
    expect(centralLm).toBeDefined();
    expect(centralLm.scale).toBe('monumental');
    expect(centralLm.localizedLabel).toBe('Central Station');
    expect(centralLm.parts.length).toBeGreaterThanOrEqual(6);
    const centralArea =
      (centralLm.boundsMeters[2] - centralLm.boundsMeters[0]) *
      (centralLm.boundsMeters[3] - centralLm.boundsMeters[1]);
    expect(centralArea).toBeGreaterThan(throughArea * 1.8);

    // 5-track Grand Central Station yard
    const railSpurs = centralGeom.streets.filter((st) => st.tier === 'rail-spur');
    expect(railSpurs.length).toBeGreaterThanOrEqual(5);

    // Eminent domain: ZERO buildings & ZERO non-station landmarks encroach within 20 m of any deflected rail track
    const minDistToDeflectedRail = (x: number, y: number): number => {
      let bestSq = Infinity;
      for (const corr of centralCtx.deflectedRailCorridors) {
        for (let i = 0; i < corr.length - 1; i++) {
          const a = corr[i]!;
          const b = corr[i + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
          const px = a[0] + u * dx;
          const py = a[1] + u * dy;
          const d2 = (x - px) ** 2 + (y - py) ** 2;
          if (d2 < bestSq) bestSq = d2;
        }
      }
      return Math.sqrt(bestSq);
    };

    for (const b of centralGeom.buildings) {
      const [bx, by] = ringCentroidMeters(b.ring);
      expect(minDistToDeflectedRail(bx, by)).toBeGreaterThanOrEqual(20);
    }
    for (const lm of centralGeom.landmarks) {
      if (lm.kind === 'rail-station') continue;
      expect(minDistToDeflectedRail(lm.centroid[0], lm.centroid[1])).toBeGreaterThanOrEqual(20);
    }

    // Trackside vegetation: dry park greenway ribbons flank the deflected rail corridor
    const railParks = centralGeom.groundAreas.filter((g) => g.kind === 'park' && g.minZoom === 9);
    expect(railParks.length).toBeGreaterThanOrEqual(1);
    for (const rp of railParks) {
      for (let i = 0; i + 1 < rp.ring.length; i += 2) {
        const vx = rp.ring[i]! / CITY_METER_SCALE;
        const vy = rp.ring[i + 1]! / CITY_METER_SCALE;
        expect(centralCtx.isInOceanOrLake(vx, vy)).toBe(false);
      }
    }
  });

  it('keeps coastal port docks out of river mouths and bridges concentric secondary rings cleanly (Nerelagia regression)', () => {
    const oceanHarborSettlement =
      baseWorld.settlements.find((s) => {
        const probe = makeScaledTestState(baseWorld, s, 'naga-amphibious', 'metropolis', {
          terrainFeatures: ['harbor', 'river-crossing', 'canals'],
          waterFeatures: ['canal', 'artificial-lake'],
        });
        return buildCitySiteContext(probe.state, probe.settlement).harborWaterfront?.isOcean === true;
      }) ?? coastalSettlement;
    const nagaBase = makeScaledTestState(baseWorld, oceanHarborSettlement, 'naga-amphibious', 'metropolis', {
      terrainFeatures: ['harbor', 'river-crossing', 'canals'],
      waterFeatures: ['canal', 'artificial-lake'],
    });
    const baseCtx = buildCitySiteContext(nagaBase.state, nagaBase.settlement);
    const shoreAnchor = baseCtx.harborWaterfront?.anchorPoint ?? [0, -500];
    const rM = nagaBase.state.meta.planetRadiusMeters;
    const [mLon, mLat] = [nagaBase.settlement.lon, nagaBase.settlement.lat];
    const dirLen = Math.hypot(shoreAnchor[0], shoreAnchor[1]) || 1;
    const ux = shoreAnchor[0] / dirLen;
    const uy = shoreAnchor[1] / dirLen;
    // Place a major river flowing straight through the settlement center out through the original shoreAnchor (river mouth)
    const [rStartLon, rStartLat] = localMetersToLonLat(mLon, mLat, -ux * 2500, -uy * 2500, rM);
    const [rMouthLon, rMouthLat] = localMetersToLonLat(mLon, mLat, ux * (dirLen + 400), uy * (dirLen + 400), rM);
    const mouthState: WorldState = {
      ...nagaBase.state,
      rivers: [
        {
          id: 9910,
          name: 'Nerelagia Mouth Test River',
          coordinates: new Float32Array([rStartLon, rStartLat, mLon, mLat, rMouthLon, rMouthLat]),
          dischargeAtVertex: new Float32Array([45, 45, 45]),
          parentRiverId: null,
          basinId: 1,
        },
      ],
    };
    const mouthCtx = buildCitySiteContext(mouthState, nagaBase.settlement);
    const mouthGeom = synthesizeSettlementGeometry(mouthState, nagaBase.settlement);
    // 1. Ocean port docks/quays/piers must NOT sit inside the river mouth
    if (mouthCtx.harborWaterfront?.isOcean) {
      for (const wa of mouthGeom.waterAreas) {
        if (wa.kind !== 'quay') continue;
        const [qx, qy] = ringCentroidMeters(wa.ring);
        expect(mouthCtx.isInRiver(qx, qy, 8)).toBe(false);
      }
    }
    // 2. Concentric rings + spokes crossing the river emit multiple flush bridges, and ZERO bridges X-cross each other!
    const bridges = mouthGeom.streets.filter((s) => s.tier === 'bridge');
    expect(bridges.length).toBeGreaterThanOrEqual(4);
    const segIntersects = (
      ax: number,
      ay: number,
      bx: number,
      by: number,
      cx: number,
      cy: number,
      dx: number,
      dy: number,
    ): boolean => {
      const rX = bx - ax;
      const rY = by - ay;
      const sX = dx - cx;
      const sY = dy - cy;
      const denom = rX * sY - rY * sX;
      if (Math.abs(denom) < 1e-9) return false;
      const qpx = cx - ax;
      const qpy = cy - ay;
      const t = (qpx * sY - qpy * sX) / denom;
      const u = (qpx * rY - qpy * rX) / denom;
      return t > 0.02 && t < 0.98 && u > 0.02 && u < 0.98;
    };
    for (let i = 0; i < bridges.length; i++) {
      const bi = bridges[i]!;
      const ax = bi.coords[0]! / CITY_METER_SCALE;
      const ay = bi.coords[1]! / CITY_METER_SCALE;
      const bx = bi.coords[bi.coords.length - 2]! / CITY_METER_SCALE;
      const by = bi.coords[bi.coords.length - 1]! / CITY_METER_SCALE;
      for (let j = i + 1; j < bridges.length; j++) {
        const bj = bridges[j]!;
        const cx = bj.coords[0]! / CITY_METER_SCALE;
        const cy = bj.coords[1]! / CITY_METER_SCALE;
        const dx = bj.coords[bj.coords.length - 2]! / CITY_METER_SCALE;
        const dy = bj.coords[bj.coords.length - 1]! / CITY_METER_SCALE;
        expect(segIntersects(ax, ay, bx, by, cx, cy, dx, dy)).toBe(false);
      }
    }
  });
});
