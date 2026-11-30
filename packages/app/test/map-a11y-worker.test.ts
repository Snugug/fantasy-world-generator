import { describe, expect, it } from 'vitest';
import {
  BIOMES,
  EARTH_RADIUS_METERS,
  localMetersToLonLat,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  computePolityGeoSummaries,
  extractCellsBoundaryRings,
  extractCityA11yDetails,
  extractNaturalLandmarks,
} from '../src/lib/map-a11y/worker-helpers.js';

describe('map-a11y worker helpers', () => {
  it('computes polity geographic bounds and anchor from land cells with capital fallback', () => {
    const state = {
      meta: { bounds: { minLon: -10, minLat: 30, maxLon: 10, maxLat: 50 } },
      polities: [
        { id: 1, name: 'Valtoria', capitalSettlementId: 101 },
        { id: 2, name: 'Isles', capitalSettlementId: 102 },
      ],
      settlements: [
        { id: 101, name: 'Valenhold', lon: 2, lat: 41 },
        { id: 102, name: 'Saltport', lon: -5, lat: 36 },
      ],
      mesh: {
        cellCount: 4,
        cellLon: new Float32Array([0, 4, 2, 8]),
        cellLat: new Float32Array([40, 44, 42, 48]),
      },
      cells: {
        elevationMeters: new Float32Array([100, 120, 150, -50]),
        polityId: new Uint16Array([1, 1, 1, 1]),
      },
    } as unknown as WorldState;

    const geo = computePolityGeoSummaries(state);
    expect(geo[1]).toBeDefined();
    expect(geo[1]!.bounds).toEqual({ minLon: 0, minLat: 40, maxLon: 4, maxLat: 44 });
    expect(geo[1]!.anchorLon).toBeCloseTo(2, 4);
    expect(geo[1]!.anchorLat).toBeCloseTo(42, 4);

    // Polity 2 has no land cells in mock -> falls back to capital coordinates
    expect(geo[2]).toBeDefined();
    expect(geo[2]!.anchorLon).toBe(-5);
    expect(geo[2]!.anchorLat).toBe(36);
    expect(geo[2]!.bounds.minLon).toBeLessThan(-5);
    expect(geo[2]!.bounds.maxLon).toBeGreaterThan(-5);
  });

  it('extracts street-level wards and landmarks with geographic coordinates', () => {
    const settlement = {
      id: 7,
      name: 'Highbridge',
      lon: 10.0,
      lat: 45.0,
    } as unknown as Settlement;

    const geom = {
      wards: [
        {
          wardId: 'w-1',
          name: 'Market Quarter',
          landUse: 'commercial',
          centroid: [250, -120] as [number, number],
          // A 100 m square with a corner on the town's centre (rings are in quarter metres).
          ring: new Int16Array([0, 0, 400, 0, 400, 400, 0, 400]),
        },
      ],
      landmarks: [
        {
          id: 1,
          institutionId: 'inst-1',
          wardId: 'w-1',
          kind: 'palace',
          localizedLabel: 'Sun Palace',
          scale: 'monumental',
          centroid: [-180, 300] as [number, number],
        },
      ],
    } as unknown as RealizedSettlementGeometry;

    const details = extractCityA11yDetails(settlement, geom, EARTH_RADIUS_METERS);
    expect(details.wards).toHaveLength(1);
    expect(details.wards[0]!.name).toBe('Market Quarter');
    const [expectedWardLon, expectedWardLat] = localMetersToLonLat(
      10,
      45,
      250,
      -120,
      EARTH_RADIUS_METERS,
    );
    expect(details.wards[0]!.lon).toBeCloseTo(expectedWardLon, 6);
    expect(details.wards[0]!.lat).toBeCloseTo(expectedWardLat, 6);
    // The ward's boundary, for its outline on the map: each corner where the map draws it.
    const outline = details.wards[0]!.outline;
    expect(outline).toHaveLength(8);
    expect(outline[0]).toBeCloseTo(10, 6);
    expect(outline[1]).toBeCloseTo(45, 6);
    const [cornerLon, cornerLat] = localMetersToLonLat(10, 45, 100, 100, EARTH_RADIUS_METERS);
    expect(outline[4]).toBeCloseTo(cornerLon, 6);
    expect(outline[5]).toBeCloseTo(cornerLat, 6);

    expect(details.landmarks).toHaveLength(1);
    expect(details.landmarks[0]!.localizedLabel).toBe('Sun Palace');
    const [expectedLmLon, expectedLmLat] = localMetersToLonLat(
      10,
      45,
      -180,
      300,
      EARTH_RADIUS_METERS,
    );
    expect(details.landmarks[0]!.lon).toBeCloseTo(expectedLmLon, 6);
    expect(details.landmarks[0]!.lat).toBeCloseTo(expectedLmLat, 6);
  });

  it('extracts merged and smoothed boundary rings including interior holes', () => {
    // Build a 3x3 regular quad grid of cells (16 vertices at coords 0..3 x 0..3)
    const vertexLon = new Float32Array(16);
    const vertexLat = new Float32Array(16);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const vid = r * 4 + c;
        vertexLon[vid] = c;
        vertexLat[vid] = r;
      }
    }
    const cellVertexIds = new Uint32Array(9 * 4);
    const cellVertexOffsets = new Uint32Array(10);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * 4 + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + 5;
        cellVertexIds[off + 3] = v00 + 4;
      }
    }
    cellVertexOffsets[9] = 36;
    const mesh = { cellVertexOffsets, cellVertexIds, vertexLon, vertexLat };

    // 2 adjacent horizontal cells [0, 1] -> interior shared edge cancels -> single 2x1 boundary (6 edges -> 12 Chaikin pts = 24 floats)
    const merged = extractCellsBoundaryRings(mesh, [0, 1]);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toHaveLength(24);

    // 3x3 donut omitting center cell 4 -> outer loop + interior hole loop
    const donut = extractCellsBoundaryRings(mesh, [0, 1, 2, 3, 5, 6, 7, 8]);
    expect(donut).toHaveLength(2);
  });

  it('attaches area outlines and bounds to lakes and forests while keeping peaks as points', () => {
    // 3x3 quad grid of 9 cells (16 vertices):
    // Cells 0,1 = Lake (waterbodyId=7); Cells 2,3,5,6,7 = Temperate Deciduous Forest; Cell 8 = 2200m Peak (all polity 1)
    const vertexLon = new Float32Array(16);
    const vertexLat = new Float32Array(16);
    const cellLon = new Float32Array(9);
    const cellLat = new Float32Array(9);
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 4; c++) {
        const vid = r * 4 + c;
        vertexLon[vid] = c;
        vertexLat[vid] = r;
      }
    }
    const cellVertexIds = new Uint32Array(9 * 4);
    const cellVertexOffsets = new Uint32Array(10);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        const off = cid * 4;
        cellVertexOffsets[cid] = off;
        const v00 = r * 4 + c;
        cellVertexIds[off] = v00;
        cellVertexIds[off + 1] = v00 + 1;
        cellVertexIds[off + 2] = v00 + 5;
        cellVertexIds[off + 3] = v00 + 4;
        cellLon[cid] = c + 0.5;
        cellLat[cid] = r + 0.5;
      }
    }
    cellVertexOffsets[9] = 36;

    // 4-neighbor adjacency for 3x3 grid
    const nbOffsets = new Uint32Array(10);
    const nbIds: number[] = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const cid = r * 3 + c;
        nbOffsets[cid] = nbIds.length;
        if (r > 0) nbIds.push((r - 1) * 3 + c);
        if (r < 2) nbIds.push((r + 1) * 3 + c);
        if (c > 0) nbIds.push(r * 3 + (c - 1));
        if (c < 2) nbIds.push(r * 3 + (c + 1));
      }
    }
    nbOffsets[9] = nbIds.length;

    const forestBiomeId = BIOMES.indexOf('temperate-deciduous-forest');
    const grassBiomeId = BIOMES.indexOf('temperate-grassland');
    const state = {
      meta: {
        worldSeed: 123,
        planetRadiusMeters: EARTH_RADIUS_METERS,
        bounds: { minLon: 0, minLat: 0, maxLon: 3, maxLat: 3 },
      },
      cultures: [{ id: 1, name: 'Sylvans', namebaseId: 'nb1' }],
      namebases: [{ id: 'nb1', name: 'Test', minLength: 4, maxLength: 7, d: '', repeatableLetters: 'lrs', words: ['sylva', 'grove', 'meren', 'tarn'] }],
      religions: [{ id: 1, name: 'Green Way', form: 'communion' }],
      volcanoes: [],
      waterbodies: [{ id: 7, kind: 'freshwater-lake', polygonRings: [] }],
      mesh: {
        cellCount: 9,
        cellLon,
        cellLat,
        cellVertexOffsets,
        cellVertexIds,
        vertexLon,
        vertexLat,
        cellNeighborOffsets: nbOffsets,
        cellNeighborIds: new Uint32Array(nbIds),
      },
      cells: {
        elevationMeters: new Float32Array([50, 50, 120, 130, 100, 140, 150, 160, 2200]),
        waterbodyId: new Int32Array([7, 7, -1, -1, -1, -1, -1, -1, -1]),
        biomeId: new Uint8Array([
          forestBiomeId,
          forestBiomeId,
          grassBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          forestBiomeId,
          grassBiomeId,
        ]),
        polityId: new Uint16Array([0, 0, 1, 1, 1, 1, 1, 1, 1]),
        provinceId: new Uint16Array(9).fill(1),
        municipalityId: new Uint16Array(9).fill(1),
        religionId: new Uint16Array(9).fill(1),
        cultureId: new Uint16Array(9).fill(1),
      },
    } as unknown as WorldState;

    const { naturalLandmarks, lakeOutlines } = extractNaturalLandmarks(state);
    expect(lakeOutlines[7]).toBeDefined();
    expect(lakeOutlines[7]!.length).toBeGreaterThanOrEqual(1);

    const lake = naturalLandmarks.find((n) => n.kind === 'lake');
    const forest = naturalLandmarks.find((n) => n.kind === 'forest');
    const peak = naturalLandmarks.find((n) => n.kind === 'peak');
    expect(lake?.outlines?.length).toBeGreaterThanOrEqual(1);
    expect(lake?.bounds).toBeDefined();
    expect(forest?.outlines?.length).toBeGreaterThanOrEqual(1);
    expect(forest?.bounds).toBeDefined();
    expect(peak).toBeDefined();
    expect(peak?.outlines).toBeUndefined();
  });
});
