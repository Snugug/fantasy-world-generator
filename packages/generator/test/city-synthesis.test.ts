import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_STYLES,
  CITY_METER_SCALE,
  dequantizeCityMeters,
  localMetersToLonLat,
  lonLatToLocalMeters,
  resolveInstitutionLabel,
  resolveSettlementScaleBand,
  type ArchitecturalStyle,
  type RealizedSettlementGeometry,
  type RailService,
  type River,
  type Route,
  type Settlement,
  type SettlementScaleBand,
  type WorldState,
} from '@fantasy-maps/core';
import { completeTransportNetworks, generateWorld, rescaleWorldState, synthesizeSettlementGeometry } from '../src/index.js';
import { buildCitySiteContext } from '../src/city/site-context.js';
import { CITY_STYLE_PROFILES } from '../src/city/style-profiles.js';
import { landmarkPartRing } from '../src/city/landmarks.js';
import { generateStreetNetwork } from '../src/city/street-networks.js';
import { createPrng, deriveSeed } from '@fantasy-maps/core';
import { makeScaledTestState } from './helpers/city-test-states.js';
import { cachedCityData, cachedWorld } from './helpers/world-cache.js';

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

// What is expected below comes from the design (city-level tile rendering design §2.2 to §2.5 and the
// budgets of §4.4) and from layouts the owner rejected in named cities (Halzburzburi, Wuwei, Tianming,
// Nerelagia), not from what the synthesizer happens to produce. If a test here fails, the synthesizer
// is wrong: do not change an expected value to match its output.

/** A river through a settlement, as the world would hold it. */
function testRiver(id: number, name: string, lonLat: number[], discharge: number): River {
  return {
    id,
    name,
    coordinates: new Float32Array(lonLat),
    dischargeAtVertex: new Float32Array(lonLat.length / 2).fill(discharge),
    mouthWaterbodyId: 0,
    pinned: false,
  };
}

/** A rail route out of a settlement, as the world would hold it. */
function testRailRoute(id: number, fromId: number, toId: number, cellId: number, lonLat: number[]): Route {
  return {
    id,
    medium: 'rail',
    surface: null,
    fromSettlementId: fromId,
    toSettlementId: toId,
    coordinates: new Float32Array(lonLat),
    cellPath: new Uint32Array([cellId]),
    traffic: { trade: 0.4, administrative: 0.2, pilgrimage: 0, military: 0 },
    pinned: false,
  };
}

describe('street-level city synthesis', () => {
  const baseWorld = cachedWorld('city-synthesis baseWorld 2026', () =>
    generateWorld({
      worldSeed: 2026,
      targetCellCount: 2500,
      polityCount: 5,
      settlementCount: 30,
    }),
  );
  const inlandSettlement =
    baseWorld.settlements.find((s) => !s.physicalForm.terrainFeatures.includes('harbor')) ??
    baseWorld.settlements[0]!;
  const coastalSettlement =
    baseWorld.settlements.find((s) => s.physicalForm.terrainFeatures.includes('harbor')) ??
    baseWorld.settlements[0]!;

  const scaledInlandCache = new Map<
    string,
    { state: WorldState; settlement: Settlement; geom: RealizedSettlementGeometry }
  >();
  const scaledInland = (style: ArchitecturalStyle, band: SettlementScaleBand) => {
    const key = `${style}:${band}`;
    let hit = scaledInlandCache.get(key);
    if (!hit) {
      const { state, settlement } = makeScaledTestState(baseWorld, inlandSettlement, style, band);
      const geom = cachedCityData<RealizedSettlementGeometry>(`city-scaled-inland-2026-${style}-${band}`, () =>
        synthesizeSettlementGeometry(state, settlement),
      );
      hit = { state, settlement, geom };
      scaledInlandCache.set(key, hit);
    }
    return hit;
  };

  const baseGeomCache = new Map<number, RealizedSettlementGeometry>();
  const baseWorldGeom = (s: Settlement): RealizedSettlementGeometry => {
    let g = baseGeomCache.get(s.id);
    if (!g) {
      g = cachedCityData<RealizedSettlementGeometry>(`city-baseWorld-2026-${s.id}`, () =>
        synthesizeSettlementGeometry(baseWorld, s),
      );
      baseGeomCache.set(s.id, g);
    }
    return g;
  };

  it('generating a world lays out no city: every settlement\'s street-level geometry is left empty until asked for', () => {
    for (const s of baseWorld.settlements) {
      expect(s.realizedGeometry).toBeNull();
    }
  });

  it('laying out the same settlement twice gives the same city', () => {
    const a = synthesizeSettlementGeometry(baseWorld, inlandSettlement);
    const b = synthesizeSettlementGeometry(baseWorld, inlandSettlement);
    expect(b).toEqual(a);
  });

  // Building counts per scale band are the design's (§2.4).
  const bandCounts: Record<SettlementScaleBand, [number, number]> = {
    village: [30, 80],
    town: [120, 350],
    city: [400, 900],
    metropolis: [900, 1800],
  };

  it.each(ARCHITECTURAL_STYLES.map((style, idx) => [style, idx] as const))(
    '%s (style %i): at every scale band the city has real ward, ground, water, wall-node, building and landmark shapes, a building count inside the band, and more buildings than the band below',
    (style, idx) => {
      let prevBuildings = 0;

      for (const band of ['village', 'town', 'city', 'metropolis'] as const) {
        const { settlement, geom } = scaledInland(style, band);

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
    },
  );

  it.each(ARCHITECTURAL_STYLES)('a %s village has no walls', (style) => {
    const { geom } = scaledInland(style, 'village');
    expect(geom.walls.length).toBe(0);
    expect(geom.fortNodes.length).toBe(0);
  });

  it.each(['maya', 'polynesian', 'hillside-burrow', 'sylvan-canopy', 'naga-amphibious'] as const)(
    'a %s metropolis has no walls (the tradition never walls its cities)',
    (unwalledStyle) => {
      const { geom } = scaledInland(unwalledStyle, 'metropolis');
      expect(geom.walls.length).toBe(0);
      expect(geom.fortNodes.length).toBe(0);
    },
  );

  it('a nomadic provincial city is an unwalled camp of tents', () => {
    const nomadicTown = makeScaledTestState(baseWorld, inlandSettlement, 'nomadic', 'city', {
      administrativeTier: 'provincial',
    });
    const geom = synthesizeSettlementGeometry(nomadicTown.state, nomadicTown.settlement);
    expect(geom.walls.length).toBe(0);
    expect(geom.buildings.some((b) => b.kind === 'tent')).toBe(true);
  });

  it('a nomadic capital has a walled core', () => {
    const nomadicCap = makeScaledTestState(baseWorld, inlandSettlement, 'nomadic', 'metropolis', {
      administrativeTier: 'capital',
    });
    expect(synthesizeSettlementGeometry(nomadicCap.state, nomadicCap.settlement).walls.length).toBeGreaterThan(0);
  });

  it('a medieval-european metropolis has walls with towers or gates', () => {
    const { geom } = scaledInland('medieval-european', 'metropolis');
    expect(geom.walls.length).toBeGreaterThan(0);
    expect(geom.fortNodes.length).toBeGreaterThan(0);
  });

  it('every house of a coastal greco-roman city stands on land, not in the sea', () => {
    const landmassRings = baseWorld.landmassPolygons;
    expect(landmassRings.length).toBeGreaterThan(0);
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
  });

  it('a coastal naga-amphibious city has water areas of its own', () => {
    const nagaTest = makeScaledTestState(baseWorld, coastalSettlement, 'naga-amphibious', 'city');
    const nagaGeom = synthesizeSettlementGeometry(nagaTest.state, nagaTest.settlement);
    expect(nagaGeom.waterAreas.length).toBeGreaterThan(0);
  });

  it('a central-mexican city has chinampa canals on a canal site and none on a dry bluff', () => {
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
  });

  it.each(['subterranean-hold', 'puebloan', 'hillside-burrow', 'insectoid-hive', 'clockwork-automaton'] as const)(
    'a %s city has an underground layer: an underground street or an underground part of a landmark',
    (subStyle) => {
      const { geom: subGeom } = scaledInland(subStyle, 'city');
      const hasSubStreet = subGeom.streets.some((st) => st.tier === 'subterranean');
      const hasSubPart = subGeom.landmarks.some((lm) => lm.parts.some((pt) => pt.role === 'subterranean'));
      expect(hasSubStreet || hasSubPart).toBe(true);
    },
  );

  it('for the same population a cyclopean city covers more than twice the span of a greco-roman one, which is larger than a hillside-burrow one', () => {
    const { geom: gBurrow } = scaledInland('hillside-burrow', 'city');
    const { geom: gRoman } = scaledInland('greco-roman', 'city');
    const { geom: gCyclopean } = scaledInland('cyclopean-primordial', 'city');

    const span = (b: [number, number, number, number]) => Math.hypot(b[2] - b[0], b[3] - b[1]);
    expect(span(gCyclopean.boundsMeters)).toBeGreaterThan(span(gRoman.boundsMeters) * 2.0);
    expect(span(gRoman.boundsMeters)).toBeGreaterThan(span(gBurrow.boundsMeters) * 1.15);
  });

  it('rescaling the world throws away the laid-out geometry of an unpinned settlement', () => {
    const cloned = structuredClone(baseWorld);
    const s = cloned.settlements[0]!;
    s.realizedGeometry = structuredClone(baseWorldGeom(s));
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
      rivers: [testRiver(9999, 'Test Reach River', [r0Lon, r0Lat, riverTown.lon, riverTown.lat, r1Lon, r1Lat], 28)],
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
    const harborTarget =
      baseWorld.settlements.find(
        (s) => s.physicalForm.terrainFeatures.includes('harbor') && buildCitySiteContext(baseWorld, s).harborWaterfront !== null,
      ) ?? baseWorld.settlements.find((s) => s.physicalForm.terrainFeatures.includes('harbor'));
    if (harborTarget) {
      const hCtx = buildCitySiteContext(baseWorld, harborTarget);
      expect(hCtx.harborWaterfront).not.toBeNull();
      const hGeom = baseWorldGeom(harborTarget);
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

    const makeRail = (id: number, fromId: number, toId: number, pts: number[]) =>
      testRailRoute(id, fromId, toId, railTown.cellId, pts);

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
                  fortified: false,
                  pinned: false,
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
      rivers: [testRiver(9901, 'Bridge Test River', [rLon0, rLat0, rLon1, rLat1], 14)],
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
        { id: 'hub-rail', kind: 'rail-station', domain: 'commercial', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
        { id: 'hub-sky', kind: 'skyport', domain: 'commercial', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
        { id: 'hub-tele', kind: 'teleportation-circle', domain: 'education', scale: 'major', anchoredWardId: hubBase.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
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
        { id: 'w-rail', kind: 'rail-station', domain: 'commercial', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
        { id: 'w-sky', kind: 'skyport', domain: 'commercial', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
        { id: 'w-tele', kind: 'teleportation-circle', domain: 'education', scale: 'major', anchoredWardId: wuweiLike.settlement.wards[0]?.id, distribution: 'portal', fortified: false, pinned: false },
      ],
    };
    const wuweiState: WorldState = {
      ...wuweiLike.state,
      settlements: wuweiLike.state.settlements.map((s) => (s.id === wuweiTown.id ? wuweiTown : s)),
      rivers: [testRiver(9902, 'Wuwei Test River', [r0Lon, r0Lat, wuweiTown.lon, wuweiTown.lat, r1Lon, r1Lat], 32)],
    };
    const wCtx = buildCitySiteContext(wuweiState, wuweiTown);
    expect(wCtx.isInRiver(wCtx.center[0], wCtx.center[1], 18)).toBe(false);
    const wGeom = synthesizeSettlementGeometry(wuweiState, wuweiTown);
    expect(wGeom.buildings.length).toBeGreaterThanOrEqual(900);
    expect(wGeom.streets.some((s) => s.tier === 'bridge')).toBe(true);

    // 3. Xianxia crag-bridge-network (Tianming regression): inner octagonal ring encircles center with no center pinch
    const xianxia = scaledInland('xianxia-celestial', 'metropolis');
    const xCtx = buildCitySiteContext(xianxia.state, xianxia.settlement);
    const xGeom = xianxia.geom;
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
      const geom = baseWorldGeom(s);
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
    const makeRail = (id: number, fromId: number, toId: number, coords: number[]) =>
      testRailRoute(id, fromId, toId, railCity.cellId, coords);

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
                fortified: false,
                pinned: false,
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
        // An east-west service through the city and a northern one that ends there.
        { id: 1, routeIds: [8101, 8102], stationIds: [999992, railCity.id, 999991], kind: 'passenger', trainsPerDay: 9 },
        { id: 2, routeIds: [8103], stationIds: [railCity.id, 999993], kind: 'passenger', trainsPerDay: 4 },
      ] satisfies RailService[],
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
      rivers: [testRiver(9910, 'Nerelagia Mouth Test River', [rStartLon, rStartLat, mLon, mLat, rMouthLon, rMouthLat], 45)],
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

  it('connects a coastal Greco-Roman harbor city (seed 956257) ring road continuously, joins all external gates flush, and extends the main avenue straight to the harbor without a parallel double road', () => {
    let rawPre: WorldState | undefined;
    const getRawPre = (): WorldState =>
      (rawPre ??= generateWorld({ worldSeed: 956257 }, { stopBeforeTransport: true }));
    const world = cachedWorld('kenas-956257-prerail', getRawPre);
    const matchesKenasProfile = (s: Settlement, requireStyle: boolean): boolean => {
      if (s.administrativeTier === 'none') return false;
      if (!s.physicalForm.terrainFeatures.includes('harbor')) return false;
      const c = buildCitySiteContext(world, s);
      return (
        (!requireStyle || (c.style === 'greco-roman' && c.palimpsest.streetStyle() === 'greco-roman')) &&
        c.localRiverRuns.length === 0 &&
        c.roadGateEntries.length >= 3 &&
        c.harborWaterfront !== null &&
        Math.hypot(c.harborWaterfront.anchorPoint[0], c.harborWaterfront.anchorPoint[1]) > 900
      );
    };
    let kenas =
      world.settlements.find((s) => s.name === 'Kenas') ??
      world.settlements.find((s) => matchesKenasProfile(s, true));
    let testWorld = world;
    if (!kenas) {
      const coastal = world.settlements.find((s) => matchesKenasProfile(s, false));
      if (coastal) {
        const res = makeScaledTestState(world, coastal, 'greco-roman', 'city', {
          terrainFeatures: ['harbor'],
        });
        testWorld = res.state;
        kenas = res.settlement;
        kenas.pinned = true;
      }
    }
    expect(kenas).toBeDefined();
    const ctx = buildCitySiteContext(testWorld, kenas!);
    const geom = cachedCityData<RealizedSettlementGeometry>(`city-kenas-956257-prerail-${kenas!.id}`, () =>
      synthesizeSettlementGeometry(testWorld, kenas!),
    );

    const arterials = geom.streets
      .filter((st) => st.tier === 'arterial' || st.tier === 'causeway' || st.tier === 'bridge')
      .map((st) => {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i + 1 < st.coords.length; i += 2) {
          pts.push([st.coords[i]! / CITY_METER_SCALE, st.coords[i + 1]! / CITY_METER_SCALE]);
        }
        return { st, pts };
      });

    // 1. Perimeter ring road is a single closed, uniform circular loop (no gaps, no belt-squeezed waist)
    const closedRings = arterials.filter(({ pts }) => {
      if (pts.length < 12) return false;
      const a = pts[0]!;
      const b = pts[pts.length - 1]!;
      return Math.hypot(a[0] - b[0], a[1] - b[1]) < 4;
    });
    expect(closedRings.length).toBeGreaterThanOrEqual(1);
    const ringRadii = closedRings[0]!.pts.map(([x, y]) => Math.hypot(x, y));
    const ringMinR = Math.min(...ringRadii);
    const ringMaxR = Math.max(...ringRadii);
    expect(ringMaxR - ringMinR).toBeLessThan(8);

    // 2. Every external highway gate connects flush onto the arterial network
    const minDistToArterials = (px: number, py: number, skipIdx = -1): number => {
      let best = Infinity;
      for (let i = 0; i < arterials.length; i++) {
        if (i === skipIdx) continue;
        const pts = arterials[i]!.pts;
        for (let k = 0; k < pts.length - 1; k++) {
          const a = pts[k]!;
          const b = pts[k + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
          const d = Math.hypot(px - (a[0] + u * dx), py - (a[1] + u * dy));
          if (d < best) best = d;
        }
      }
      return best;
    };

    expect(ctx.roadGateEntries.length).toBeGreaterThanOrEqual(3);
    for (const gate of ctx.roadGateEntries) {
      expect(minDistToArterials(gate.pos[0], gate.pos[1])).toBeLessThan(8);
    }

    // 3. Every arterial piece touches at least one other arterial piece (checking both vertex-to-segment
    //    proximity in both directions so T-junctions landing mid-segment count properly!)
    for (let i = 0; i < arterials.length; i++) {
      const ptsA = arterials[i]!.pts;
      let minTouch = Infinity;
      for (const p of ptsA) {
        const d = minDistToArterials(p[0], p[1], i);
        if (d < minTouch) minTouch = d;
      }
      for (let j = 0; j < arterials.length; j++) {
        if (j === i) continue;
        for (const p of arterials[j]!.pts) {
          for (let k = 0; k < ptsA.length - 1; k++) {
            const a = ptsA[k]!;
            const b = ptsA[k + 1]!;
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const l2 = dx * dx + dy * dy;
            const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
            const d = Math.hypot(p[0] - (a[0] + u * dx), p[1] - (a[1] + u * dy));
            if (d < minTouch) minTouch = d;
          }
        }
      }
      expect(minTouch).toBeLessThan(10);
    }

    // 4. Harbor approach extends straight from Cardo's southern endpoint with zero parallel overlap
    expect(ctx.harborWaterfront).not.toBeNull();
    const harborAnchor = ctx.harborWaterfront!.anchorPoint;
    const harborDist = Math.hypot(harborAnchor[0], harborAnchor[1]);
    expect(minDistToArterials(harborAnchor[0], harborAnchor[1])).toBeLessThan(24);
    const harborR = Math.hypot(harborAnchor[0], harborAnchor[1]);
    const harborApproaches = arterials.filter(({ pts }) => {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      const r0 = Math.hypot(first[0], first[1]);
      const r1 = Math.hypot(last[0], last[1]);
      const d0 = Math.hypot(first[0] - harborAnchor[0], first[1] - harborAnchor[1]);
      const d1 = Math.hypot(last[0] - harborAnchor[0], last[1] - harborAnchor[1]);
      return Math.min(d0, d1) < 60 && Math.max(r0, r1) > ringMaxR + 60 && Math.min(r0, r1) < harborR - 100;
    });
    expect(harborApproaches.length).toBe(1);
    // Must begin right at Cardo's southern ring-road intersection (not overlapping parallel inside the city)
    const hPts = harborApproaches[0]!.pts;
    const innerR = Math.min(Math.hypot(hPts[0]![0], hPts[0]![1]), Math.hypot(hPts[hPts.length - 1]![0], hPts[hPts.length - 1]![1]));
    expect(innerR).toBeGreaterThan(ringMinR - 10);

    // 5. Urban pad cleanly wraps the circular city AND buildings just outside the outer ring,
    //    without a concave belt pinch inside the ring or a giant empty countryside blob toward the harbor
    const urbanPad = geom.groundAreas.find((g) => g.kind === 'urban-pad');
    expect(urbanPad).toBeDefined();
    const padPts: Array<[number, number]> = [];
    for (let i = 0; i + 1 < urbanPad!.ring.length; i += 2) {
      padPts.push([dequantizeCityMeters(urbanPad!.ring[i]!), dequantizeCityMeters(urbanPad!.ring[i + 1]!)]);
    }
    const padRadii = padPts.map(([x, y]) => Math.hypot(x, y));
    expect(Math.min(...padRadii)).toBeGreaterThan(ringMaxR);
    // Tracks the actual outermost building closely instead of ballooning into an empty harbor blob
    let maxBldgVertexR = 0;
    for (const b of geom.buildings) {
      for (let i = 0; i + 1 < b.ring.length; i += 2) {
        const r = Math.hypot(dequantizeCityMeters(b.ring[i]!), dequantizeCityMeters(b.ring[i + 1]!));
        if (r > maxBldgVertexR) maxBldgVertexR = r;
      }
    }
    expect(Math.max(...padRadii)).toBeLessThan(maxBldgVertexR + 36);
    // Every placed building centroid (including outer-ring cottages) sits inside the urban pad
    const ptInPad = (px: number, py: number): boolean => {
      let inside = false;
      for (let i = 0, n = padPts.length, j = n - 1; i < n; j = i++) {
        const xi = padPts[i]![0];
        const yi = padPts[i]![1];
        const xj = padPts[j]![0];
        const yj = padPts[j]![1];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
          inside = !inside;
        }
      }
      return inside;
    };
    let insideCount = 0;
    for (const b of geom.buildings) {
      let sx = 0;
      let sy = 0;
      const vc = b.ring.length >>> 1;
      for (let i = 0; i + 1 < b.ring.length; i += 2) {
        sx += dequantizeCityMeters(b.ring[i]!);
        sy += dequantizeCityMeters(b.ring[i + 1]!);
      }
      if (vc > 0 && ptInPad(sx / vc, sy / vc)) insideCount++;
    }
    expect(insideCount).toBe(geom.buildings.length);

    // 6. Adaptive Greco-Roman main roads: external highway gates & harbor approaches align
    //    directly with internal Forum-connected arterials across multiple Greco-Roman cities
    const grecoCities: Array<{ st: WorldState; city: Settlement }> = [];
    for (const cityName of ['kenas', 'chios', 'tragasos']) {
      const found = world.settlements.find((s) => s.name.toLowerCase() === cityName);
      if (found) grecoCities.push({ st: world, city: found });
    }
    if (grecoCities.length < 3) {
      grecoCities.length = 0;
      grecoCities.push({ st: testWorld, city: kenas! });
      for (const s of world.settlements) {
        if (grecoCities.length >= 3) break;
        if (s.id === kenas!.id) continue;
        const c = buildCitySiteContext(world, s);
        if (c.localRiverRuns.length > 0 || c.roadGateEntries.length < 2) continue;
        const scaled = makeScaledTestState(world, s, 'greco-roman', 'city');
        grecoCities.push({ st: scaled.state, city: scaled.settlement });
      }
    }
    expect(grecoCities.length).toBeGreaterThanOrEqual(3);
    for (const { st: cWorld, city } of grecoCities) {
      const cCtx = buildCitySiteContext(cWorld, city);
      const cGeom = synthesizeSettlementGeometry(cWorld, city);
      const cArterials = cGeom.streets
        .filter((st) => st.tier === 'arterial')
        .map((st) => {
          const pts: Array<[number, number]> = [];
          for (let i = 0; i + 1 < st.coords.length; i += 2) {
            pts.push([dequantizeCityMeters(st.coords[i]!), dequantizeCityMeters(st.coords[i + 1]!)]);
          }
          return pts;
        });
      // Internal Forum-connected arterials (passing within 10m of center, non-closed)
      const forumArms = cArterials.filter((pts) => {
        if (pts.length < 2) return false;
        const closed = Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) < 15;
        if (closed) return false;
        for (let k = 0; k < pts.length - 1; k++) {
          const a = pts[k]!;
          const b = pts[k + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const u = l2 > 1e-8 ? Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2)) : 0;
          if (Math.hypot(a[0] + u * dx, a[1] + u * dy) < 10) return true;
        }
        return false;
      });
      const armEndpoints = forumArms.flatMap((pts) => [pts[0]!, pts[pts.length - 1]!]);
      const ringR = Math.hypot(armEndpoints[0]![0], armEndpoints[0]![1]);
      // Every external gate aligns directly with a Forum-connected arterial endpoint on the ring
      for (const gate of cCtx.roadGateEntries) {
        const expectedOnRing: [number, number] = [Math.cos(gate.angleRad) * ringR, Math.sin(gate.angleRad) * ringR];
        const minEpDist = Math.min(
          ...armEndpoints.map(([ex, ey]) => Math.hypot(ex - expectedOnRing[0], ey - expectedOnRing[1])),
        );
        expect(minEpDist).toBeLessThan(8);
      }
      // Harbor approach also aligns directly with a Forum-connected arterial endpoint on the ring
      if (cCtx.harborWaterfront) {
        const { anchorPoint, waterNormal } = cCtx.harborWaterfront;
        const hAng = Math.atan2(anchorPoint[1] - waterNormal[1] * 16, anchorPoint[0] - waterNormal[0] * 16);
        const expectedHarborOnRing: [number, number] = [Math.cos(hAng) * ringR, Math.sin(hAng) * ringR];
        const minHarborEpDist = Math.min(
          ...armEndpoints.map(([ex, ey]) => Math.hypot(ex - expectedHarborOnRing[0], ey - expectedHarborOnRing[1])),
        );
        expect(minHarborEpDist).toBeLessThan(8);
      }
    }

    // Capture Kenas's pre-rail Forum-connected arterials so section 7 can verify rail siting leaves
    // every external highway completely unbroken and un-jogged (not wrapped tightly around the station).
    const preRailArterials = geom.streets
      .filter((st) => st.tier === 'arterial')
      .map((st) => {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i + 1 < st.coords.length; i += 2) {
          pts.push([st.coords[i]! / CITY_METER_SCALE, st.coords[i + 1]! / CITY_METER_SCALE]);
        }
        return pts;
      });

    // 7. After rail comes in and upgrades Kenas's roads, every external connection road towards the
    //    center (including route 296 past the terminus station) remains unbroken into the Forum [0, 0]
    //    and keeps its natural pre-rail alignment without an unrealistic jog around the station.
    const postWorld =
      testWorld === world
        ? cachedWorld('kenas-956257-postrail', () => {
            const w = getRawPre();
            completeTransportNetworks(w);
            return w;
          })
        : cachedWorld(`kenas-956257-scaled-postrail-${kenas!.id}`, () => {
            const w = structuredClone(testWorld);
            completeTransportNetworks(w);
            return w;
          });
    const postKenas = postWorld.settlements.find((s) => s.id === kenas!.id)!;
    const kenasRailCtx = buildCitySiteContext(postWorld, postKenas);
    expect(kenasRailCtx.station).not.toBeNull();
    const kenasRailGeom = cachedCityData<RealizedSettlementGeometry>(`city-kenas-956257-postrail-${postKenas.id}`, () =>
      synthesizeSettlementGeometry(postWorld, postKenas),
    );
    const railMain = kenasRailGeom.streets
      .filter((st) => (st.tier === 'arterial' || st.tier === 'causeway' || st.tier === 'bridge') && !st.railCrossing)
      .map((st) => {
        const pts: Array<[number, number]> = [];
        for (let i = 0; i + 1 < st.coords.length; i += 2) {
          pts.push([st.coords[i]! / CITY_METER_SCALE, st.coords[i + 1]! / CITY_METER_SCALE]);
        }
        return pts;
      });
    // Every external gate reaches a Forum-connected arterial on the ring without breaking at the station
    const railForumArms = railMain.filter((pts) => {
      if (pts.length < 2) return false;
      const closed = Math.hypot(pts[0]![0] - pts[pts.length - 1]![0], pts[0]![1] - pts[pts.length - 1]![1]) < 15;
      if (closed) return false;
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k]!;
        const b = pts[k + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        const u = l2 > 1e-8 ? Math.max(0, Math.min(1, (-a[0] * dx - a[1] * dy) / l2)) : 0;
        if (Math.hypot(a[0] + u * dx, a[1] + u * dy) < 10) return true;
      }
      return false;
    });
    const distToPolylines = (px: number, py: number, lines: ReadonlyArray<ReadonlyArray<[number, number]>>): number => {
      let best = Infinity;
      for (const pts of lines) {
        for (let k = 0; k + 1 < pts.length; k++) {
          const a = pts[k]!;
          const b = pts[k + 1]!;
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          const l2 = dx * dx + dy * dy;
          const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
          const d = Math.hypot(px - a[0] - u * dx, py - a[1] - u * dy);
          if (d < best) best = d;
        }
      }
      return best;
    };
    for (const gate of kenasRailCtx.roadGateEntries) {
      const expectedOnRing: [number, number] = [Math.cos(gate.angleRad) * ringMaxR, Math.sin(gate.angleRad) * ringMaxR];
      let bestArm: Array<[number, number]> | null = null;
      let minEpDist = Infinity;
      for (const arm of railForumArms) {
        for (const [ex, ey] of [arm[0]!, arm[arm.length - 1]!]) {
          const d = Math.hypot(ex - expectedOnRing[0], ey - expectedOnRing[1]);
          if (d < minEpDist) {
            minEpDist = d;
            bestArm = arm;
          }
        }
      }
      expect(minEpDist, `Kenas post-rail gate route ${gate.routeId}`).toBeLessThan(12);
      expect(bestArm).not.toBeNull();
      const maxDevFromPreRail = Math.max(...bestArm!.map(([px, py]) => distToPolylines(px, py, preRailArterials)));
      expect(
        maxDevFromPreRail,
        `Kenas post-rail route ${gate.routeId} (hub=${JSON.stringify(kenasRailCtx.station!.hub.map((v) => +v.toFixed(1)))})`,
      ).toBeLessThan(2);
    }

    // 8. Harbor Quays sits strictly on Kenas's actual southern waterfront (both pre-rail and post-rail),
    //    never dumped inland in the middle of the city, and is shaped as a long shoreline quay wall.
    for (const [label, g, c] of [
      ['pre-rail', geom, ctx],
      ['post-rail', kenasRailGeom, kenasRailCtx],
    ] as const) {
      const quayLm = g.landmarks.find((lm) => lm.kind === 'harbor');
      expect(quayLm, `Kenas ${label} Harbor Quays`).toBeDefined();
      const wf = c.harborWaterfront!;
      const distToShore = Math.hypot(
        quayLm!.centroid[0] - wf.anchorPoint[0],
        quayLm!.centroid[1] - wf.anchorPoint[1],
      );
      expect(distToShore, `Kenas ${label} Harbor Quays distance to waterfront`).toBeLessThan(65);
      // Shaped as a stone quay embankment (plinth + waterward coping wall + low landward portico)
      const plinth = quayLm!.parts.find((p) => p.role === 'plinth');
      const seaWall = quayLm!.parts.find((p) => p.role === 'wing');
      expect(plinth, `Kenas ${label} quay embankment plinth`).toBeDefined();
      expect(seaWall, `Kenas ${label} quay sea wall`).toBeDefined();
    }
  }, 120_000);

  it('connects teleportation circles, skyports, and major institutions directly to paved arterial roads across seeds', () => {
    const withTeleport = baseWorld.settlements.filter((s) =>
      s.institutions.some((inst) => inst.kind === 'teleportation-circle'),
    );
    expect(withTeleport.length).toBeGreaterThan(0);

    for (const s of withTeleport) {
      const ctx = buildCitySiteContext(baseWorld, s);
      const geom = baseWorldGeom(s);
      const mainRoads = geom.streets.filter(
        (st) => st.tier === 'arterial' || st.tier === 'causeway' || st.tier === 'bridge',
      );
      const minDist = (px: number, py: number): number => {
        let best = Infinity;
        for (const st of mainRoads) {
          for (let i = 0; i + 3 < st.coords.length; i += 2) {
            const ax = st.coords[i]! / CITY_METER_SCALE;
            const ay = st.coords[i + 1]! / CITY_METER_SCALE;
            const bx = st.coords[i + 2]! / CITY_METER_SCALE;
            const by = st.coords[i + 3]! / CITY_METER_SCALE;
            const dx = bx - ax;
            const dy = by - ay;
            const l2 = dx * dx + dy * dy;
            const u = l2 > 1e-8 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
            const d = Math.hypot(px - (ax + u * dx), py - (ay + u * dy));
            if (d < best) best = d;
          }
        }
        return best;
      };
      // From the landmark's edge to the road's edge: a road runs up to a landmark, never into it
      // (owner 2026-11-26), so the landmark's nearest part lies within 20 m of a main road.
      const fromEdge = (kind: string): number => {
        let best = Infinity;
        for (const lm of geom.landmarks) {
          if (lm.kind !== kind) continue;
          for (const part of lm.parts) {
            if (part.role === 'subterranean') continue;
            for (const p of landmarkPartRing(part)) best = Math.min(best, minDist(p[0], p[1]));
          }
        }
        return best;
      };
      const halfMain = Math.max(...mainRoads.map((st) => st.widthMeters / 2));
      if (ctx.transitHubs.teleportHubMeters) {
        expect(fromEdge('teleportation-circle') - halfMain, `${s.name} teleportation circle`).toBeLessThan(20);
      }
      if (ctx.transitHubs.skyportHubMeters) {
        expect(fromEdge('skyport') - halfMain, `${s.name} skyport`).toBeLessThan(20);
      }
    }
  });

  it('recognizes Uint32Array cellPath routes passing through a settlement without creating a phantom rail station', () => {
    const target = baseWorld.settlements.find(
      (s) =>
        !s.institutions.some((inst) => inst.kind === 'rail-station') &&
        !baseWorld.routes.some(
          (r) => r.medium === 'rail' && (r.fromSettlementId === s.id || r.toSettlementId === s.id),
        ),
    ) ?? {
      ...baseWorld.settlements[0]!,
      institutions: baseWorld.settlements[0]!.institutions.filter((inst) => inst.kind !== 'rail-station'),
    };
    const s = target;
    const baseRoutesNoRailToS = baseWorld.routes.filter(
      (r) => !(r.medium === 'rail' && (r.fromSettlementId === s.id || r.toSettlementId === s.id)),
    );
    const dLon = 0.02;
    const passingLandId = 900_001;
    const passingRailId = 900_002;
    const syntheticRoutes = [
      ...baseRoutesNoRailToS,
      {
        id: passingLandId,
        medium: 'land' as const,
        surface: 'paved-road' as const,
        fromSettlementId: 999_001,
        toSettlementId: 999_002,
        cellPath: new Uint32Array([0, s.cellId, 1]),
        coordinates: new Float32Array([s.lon - dLon, s.lat, s.lon, s.lat, s.lon + dLon, s.lat]),
        lengthMeters: 4000,
        traffic: { trade: 10, administrative: 0, pilgrimage: 0, military: 0 },
        generated: true,
        pinned: false,
      },
      {
        id: passingRailId,
        medium: 'rail' as const,
        surface: null,
        fromSettlementId: 999_003,
        toSettlementId: 999_004,
        cellPath: new Uint32Array([0, s.cellId, 1]),
        coordinates: new Float32Array([s.lon, s.lat - dLon, s.lon, s.lat, s.lon, s.lat + dLon]),
        lengthMeters: 4000,
        traffic: { trade: 10, administrative: 0, pilgrimage: 0, military: 0 },
        generated: true,
        pinned: false,
      },
    ];
    const ctx = buildCitySiteContext({ ...baseWorld, routes: syntheticRoutes }, s);
    expect(ctx.incomingRoads.some((r) => r.routeId === passingLandId)).toBe(true);
    expect(ctx.railCorridors.some((r) => r.routeId === passingRailId)).toBe(true);
    expect(ctx.railStationMode).toBe('none');
  });
});
