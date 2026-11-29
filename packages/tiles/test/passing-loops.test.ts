import {
  createEmptyWorldCells,
  createWorldMeta,
  haversineMeters,
  railStretchCapacities,
  type MeshGraph,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import {
  PASSING_LOOP_SCALAR_B,
  bandWidthPx,
  buildWorldGeoJsonSources,
} from '../src/index.js';

function makeMinimalRailWorld(opts: {
  singleTrack: boolean;
  withTunnelCoveringCenter?: boolean;
}): WorldState {
  const meta = createWorldMeta(42, { targetCellCount: 16 });
  const mesh: MeshGraph = {
    cellCount: 0,
    vertexCount: 0,
    cellLon: new Float32Array(0),
    cellLat: new Float32Array(0),
    vertexLon: new Float32Array(0),
    vertexLat: new Float32Array(0),
    cellVertexOffsets: new Uint32Array([0]),
    cellVertexIds: new Uint32Array(0),
    cellNeighborOffsets: new Uint32Array([0]),
    cellNeighborIds: new Uint32Array(0),
    cellBoundaryFlags: new Uint8Array(0),
  };
  const makeSettlement = (id: number, lon: number, pop: number, tier: Settlement['administrativeTier']): Settlement => ({
    id,
    name: `Town-${id}`,
    cellId: id,
    lon,
    lat: 40,
    polityId: 1,
    cultureId: 1,
    administrativeTier: tier,
    population: pop,
    citySeed: id * 17,
    religionShares: {},
    languageShares: {},
    boundaryPolygon: [],
    physicalForm: {
      terrainFeatures: [],
      waterFeatures: [],
      wallTopology: 'unwalled',
    },
    economy: {
      prosperity: 0.6,
      inequality: 0.3,
      wealthShares: { destitute: 0.1, poor: 0.35, modest: 0.35, affluent: 0.15, elite: 0.05 },
      sectors: { 'crop-farming': 1 },
      production: {},
      demand: {},
      surplusDeficit: {},
      tradeThroughput: 100,
    },
    institutions: [],
    wards: [],
    realizedGeometry: null,
    pinned: false,
  });

  // Single-track branch ~38 km (0.45° lon) between branch towns needing 1 passing loop (<= maxPassingLoopsPerStretch);
  // double-track main line ~102 km (1.2° lon) with heavy mixed traffic needing intermediate refuges.
  const spanLon = opts.singleTrack ? 0.45 : 1.2;
  const s1 = makeSettlement(1, 0, opts.singleTrack ? 1_200 : 40_000, opts.singleTrack ? 'none' : 'capital');
  const s2 = makeSettlement(2, spanLon, opts.singleTrack ? 1_200 : 25_000, opts.singleTrack ? 'none' : 'provincial');

  const coords: number[] = [];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    coords.push((spanLon * i) / steps, 40);
  }
  const lengthMeters = haversineMeters(0, 40, spanLon, 40, meta.planetRadiusMeters);

  const route: Route = {
    id: 10,
    medium: 'rail',
    surface: null,
    fromSettlementId: 1,
    toSettlementId: 2,
    cellPath: new Uint32Array([1, 2]),
    coordinates: new Float32Array(coords),
    lengthMeters,
    ...(opts.withTunnelCoveringCenter ? { tunnelSpans: [[0, steps]] as const } : {}),
    traffic: { trade: 50, administrative: 10, pilgrimage: 0, military: 0 },
    pinned: false,
  };

  const railServices: WorldState['railServices'] = opts.singleTrack
    ? [
        { id: 1, kind: 'passenger', routeIds: [10], stationIds: [1, 2], trainsPerDay: 4 },
        { id: 2, kind: 'goods', routeIds: [10], stationIds: [1, 2], trainsPerDay: 1 },
      ]
    : [
        { id: 1, kind: 'passenger', pattern: 'express', routeIds: [10], stationIds: [1, 2], trainsPerDay: 18 },
        { id: 2, kind: 'passenger', routeIds: [10], stationIds: [1, 2], trainsPerDay: 18 },
        { id: 3, kind: 'goods', routeIds: [10], stationIds: [1, 2], trainsPerDay: 16 },
      ];

  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(0),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: [],
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [s1, s2],
    routes: [route],
    railServices,
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
  };
}

describe('open-line passing loops and intermediate refuges', () => {
  it('emits single-track passing loops from railStretchCapacities with scalarB = PASSING_LOOP_SCALAR_B', () => {
    const state = makeMinimalRailWorld({ singleTrack: true });
    const cap = railStretchCapacities(state).get(10)!;
    expect(cap.singleTrack).toBe(true);
    expect(cap.holdingPoints).toBeGreaterThanOrEqual(1);

    const sources = buildWorldGeoJsonSources(state);
    const loops = sources.rails.features.filter((f) => f.properties?.passingLoop === 1);
    expect(loops.length).toBe(cap.holdingPoints);
    for (const f of loops) {
      expect(f.properties?.scalarB).toBe(PASSING_LOOP_SCALAR_B);
      expect(f.properties?.singleTrack).toBe(1);
      const pts = (f.geometry as GeoJSON.LineString).coordinates;
      expect(pts.length).toBeGreaterThanOrEqual(6);
      // Both ends rejoin the main centerline (lat = 40) cleanly
      expect(pts[0]![1]).toBeCloseTo(40, 5);
      expect(pts[pts.length - 1]![1]).toBeCloseTo(40, 5);
      // Midpoint diverges laterally by ~3.4 m (~0.00003° latitude)
      const mid = pts[Math.floor(pts.length / 2)]!;
      expect(Math.abs(mid[1]! - 40)).toBeGreaterThan(0.00002);
    }
  });

  it('emits paired intermediate refuge sidings on busy double-track stretches and skips tunnels', () => {
    const state = makeMinimalRailWorld({ singleTrack: false });
    const cap = railStretchCapacities(state).get(10)!;
    expect(cap.singleTrack).toBe(false);
    expect(cap.holdingPoints).toBeGreaterThanOrEqual(1);

    const sources = buildWorldGeoJsonSources(state);
    const loops = sources.rails.features.filter((f) => f.properties?.passingLoop === 1);
    // Double-track holding points emit two refuges (one outside each running line)
    expect(loops.length).toBe(cap.holdingPoints * 2);
    for (const f of loops) {
      expect(f.properties?.scalarB).toBe(PASSING_LOOP_SCALAR_B);
      expect(f.properties?.singleTrack).toBe(0);
    }

    const tunnelled = makeMinimalRailWorld({ singleTrack: false, withTunnelCoveringCenter: true });
    const tunnelLoops = buildWorldGeoJsonSources(tunnelled).rails.features.filter((f) => f.properties?.passingLoop === 1);
    expect(tunnelLoops).toEqual([]);
  });

  it('compacts multi-service stripe bands below z16 while keeping individual bands vivid and scaling 1:1 above z16', () => {
    const z13Ppm = 0.14;
    const z18Ppm = 4.4;
    // Single-service corridors stay bold (3.0 px); multi-service corridors stay >= 2.2 px per band
    // while trimming total width below the uncapped 3.0 * n corridor width
    expect(bandWidthPx(z13Ppm, 1)).toBeCloseTo(3.0, 5);
    expect(bandWidthPx(z13Ppm, 4)).toBeCloseTo(2.2, 5);
    expect(bandWidthPx(z13Ppm, 4) * 4).toBeLessThan(3.0 * 4);
    // Above z16, bands grow strictly proportionally to physical ground width
    expect(bandWidthPx(z18Ppm, 1)).toBeCloseTo(2.7 * z18Ppm, 5);
    expect(bandWidthPx(z18Ppm, 4)).toBeCloseTo((2.7 / 4) * z18Ppm, 5);
  });
});
