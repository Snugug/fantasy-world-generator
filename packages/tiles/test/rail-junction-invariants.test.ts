import {
  createEmptyWorldCells,
  createWorldMeta,
  haversineMeters,
  type MeshGraph,
  type Route,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import {
  buildWorldGeoJsonSources,
  extrudeVtLines,
  PASSING_LOOP_SCALAR_B,
  SINGLE_TRACK_RAIL_SCALAR_B,
} from '../src/index.js';
import { detectStationBufferStops } from '../src/city-tile/station-buffer-stops.js';
import { compileStationTrackwork } from '../src/city-tile/station-trackwork.js';

function makeRailWorldForParity(): WorldState {
  const meta = createWorldMeta(99, { targetCellCount: 16 });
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
  const mkSett = (id: number, lon: number, pop: number, tier: Settlement['administrativeTier']): Settlement => ({
    id,
    name: `T${id}`,
    cellId: id,
    lon,
    lat: 40,
    polityId: 1,
    cultureId: 1,
    administrativeTier: tier,
    population: pop,
    citySeed: id * 13,
    religionShares: {},
    languageShares: {},
    boundaryPolygon: [],
    physicalForm: { terrainFeatures: [], waterFeatures: [], wallTopology: 'unwalled' },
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

  const s1 = mkSett(1, 0.0, 40_000, 'capital');
  const s2 = mkSett(2, 0.45, 1_200, 'none');
  const s3 = mkSett(3, 1.45, 30_000, 'provincial');

  const lineCoords = (lonA: number, lonB: number, steps: number) => {
    const out: number[] = [];
    for (let i = 0; i <= steps; i++) out.push(lonA + ((lonB - lonA) * i) / steps, 40);
    return new Float32Array(out);
  };

  // Single-track branch (id 10): 1 -> 2
  const branch: Route = {
    id: 10,
    medium: 'rail',
    surface: null,
    fromSettlementId: 1,
    toSettlementId: 2,
    cellPath: new Uint32Array([1, 2]),
    coordinates: lineCoords(0.0, 0.45, 24),
    lengthMeters: haversineMeters(0.0, 40, 0.45, 40, meta.planetRadiusMeters),
    traffic: { trade: 20, administrative: 5, pilgrimage: 0, military: 0 },
    pinned: false,
  };
  // Busy double-track mainline (id 20): 1 -> 3 (shares 0.0..0.225 with nothing here; separate branch)
  const mainCoords: number[] = [];
  for (let i = 0; i <= 32; i++) mainCoords.push((1.45 * i) / 32, 40 + (0.2 * i) / 32);
  const mainline: Route = {
    id: 20,
    medium: 'rail',
    surface: null,
    fromSettlementId: 1,
    toSettlementId: 3,
    cellPath: new Uint32Array([1, 3]),
    coordinates: new Float32Array(mainCoords),
    lengthMeters: haversineMeters(0.0, 40, 1.45, 40.2, meta.planetRadiusMeters),
    traffic: { trade: 180, administrative: 40, pilgrimage: 0, military: 0 },
    pinned: false,
  };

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
    settlements: [s1, s2, s3],
    routes: [branch, mainline],
    railServices: [
      { id: 1, kind: 'passenger', routeIds: [10], stationIds: [1, 2], trainsPerDay: 4 },
      { id: 2, kind: 'passenger', pattern: 'express', routeIds: [20], stationIds: [1, 3], trainsPerDay: 22 },
      { id: 3, kind: 'goods', routeIds: [20], stationIds: [1, 3], trainsPerDay: 14 },
    ],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
  };
}

describe('systemic rail junction tile invariants', () => {
  it('tags single-track open rail stretches with SINGLE_TRACK_RAIL_SCALAR_B and smooths passing loop turnouts', () => {
    const state = makeRailWorldForParity();
    const sources = buildWorldGeoJsonSources(state);
    const branchFeats = sources.rails.features.filter((f) => f.id === 10 && f.properties?.passingLoop !== 1);
    const mainFeats = sources.rails.features.filter((f) => f.id === 20 && f.properties?.passingLoop !== 1);
    expect(branchFeats.length).toBeGreaterThan(0);
    expect(mainFeats.length).toBeGreaterThan(0);
    for (const f of branchFeats) {
      expect(f.properties?.scalarB).toBe(SINGLE_TRACK_RAIL_SCALAR_B);
    }
    for (const f of mainFeats) {
      expect(f.properties?.scalarB).toBe(0);
    }

    const loops = sources.rails.features.filter((f) => f.properties?.scalarB === PASSING_LOOP_SCALAR_B);
    expect(loops.length).toBeGreaterThan(0);
    for (const loop of loops) {
      const pts = (loop.geometry as GeoJSON.LineString).coordinates;
      // Smooth S-curve turnouts on both ends require dense sampling (not 3 coarse points per turnout)
      expect(pts.length).toBeGreaterThanOrEqual(18);
    }
  });

  it('does not emit degenerate zero-normal center-bevel vertices on gentle 6m turnout curves', () => {
    // Smooth 1:8 turnout curve at z15 (~9 tu per segment, ~3 deg turn per vertex)
    const pts: Array<[number, number]> = [];
    for (let i = 0; i <= 8; i++) {
      const x = 1000 + i * 9;
      const t = i / 8;
      const y = 1000 + 25 * 0.5 * (1 - Math.cos(Math.PI * t));
      pts.push([x, y]);
    }
    const buf = extrudeVtLines([
      { id: 1, type: 2, tags: { category: 5, scalarA: 10, scalarB: 0 }, geometry: [pts] },
    ]);
    let zeroExtrudeCount = 0;
    for (let i = 0; i < buf.vertices.length; i += 10) {
      const ex = buf.vertices[i + 2]!;
      const ey = buf.vertices[i + 3]!;
      if (ex === 0 && ey === 0) zeroExtrudeCount++;
    }
    expect(zeroExtrudeCount).toBe(0);
  });

  it('detects buffer stops strictly at dead-end sidings/bays and never at connected turnouts or throat ends', () => {
    // Running line from (-80, 0) to (+80, 0), throat ends at x = ±80;
    // Dead-end siding diverging from (10, 0) to (10, 3.4) -> (-30, 3.4) (dead end at (-30, 3.4)).
    const tracks = [
      [[-80, 0], [80, 0]],
      [[10, 0], [0, 1.7], [-10, 3.4], [-30, 3.4]],
    ] as const;
    const stops = detectStationBufferStops(tracks, [[-80, 0], [80, 0]]);
    expect(stops.length).toBe(1);
    expect(stops[0]!.center[0]).toBeCloseTo(-30, 3);
    expect(stops[0]!.center[1]).toBeCloseTo(3.4, 3);
  });

  it('splits overlapping switch tracks, emits unified 1.62m switch timbers, check rails, and bridges throat quantization gaps', () => {
    // Primary straight running track from (-80, 0) to (80, 0) + diverging 1:8 crossover to (80, 3.4)
    const straight: Array<[number, number]> = [[-80, 0], [80, 0]];
    const diverging: Array<[number, number]> = [];
    for (let i = 0; i <= 12; i++) {
      const x = -20 + i * 3;
      const t = i / 12;
      const y = 3.4 * (t * t * (3 - 2 * t));
      // Inject 0.25m quantization jitter
      diverging.push([Math.round(x * 4) / 4, Math.round(y * 4) / 4]);
    }
    diverging.push([80, 3.4]);

    const tw = compileStationTrackwork(
      [
        { id: 1, freight: false, widthMeters: 2.7, minZoom: 10, pts: straight },
        { id: 2, freight: false, widthMeters: 2.7, minZoom: 10, pts: diverging },
      ],
      {
        hub: [0, 0],
        axisUx: 1,
        axisUy: 0,
        throatA: 80,
        throatB: 80,
      },
    );

    // Diverging track must have an overlap run (suppressing conflicting sleepers) AND a clear run
    const divEntry = tw.tracks.find((t) => t.id === 2)!;
    expect(divEntry.overlapRuns.length).toBeGreaterThan(0);
    expect(divEntry.clearRuns.length).toBeGreaterThan(0);

    // Unified long switch timbers locked to 1.62m spacing must span across both tracks (> 2.35m)
    expect(tw.switchTimbers.length).toBeGreaterThan(5);
    const maxTimberLen = Math.max(
      ...tw.switchTimbers.map((bar) => Math.hypot(bar[1][0] - bar[0][0], bar[1][1] - bar[0][1])),
    );
    expect(maxTimberLen).toBeGreaterThan(2.5);

    // Frog crossing (~1.435m lateral separation) must emit check rails (guard rails)
    expect(tw.checkRails.length).toBeGreaterThanOrEqual(2);

    // Throat endpoints on straight running track must extend outward by >= 0.5m to bridge 0.25m quantization
    const mainRun = tw.tracks.find((t) => t.id === 1)!.clearRuns[0]!.pts;
    expect(mainRun[0]![0]).toBeLessThanOrEqual(-80.5);
    expect(mainRun[mainRun.length - 1]![0]).toBeGreaterThanOrEqual(80.5);
  });
});
