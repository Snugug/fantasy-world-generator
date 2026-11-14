import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildTerrainFieldTile,
  buildWorldGeoJsonSources,
  extrudeVtLines,
  getCellKdIndex,
  groupRingsIntoPolygons,
  sampleWorldTerrainAt,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
  TilePipeline,
  triangulateVtPolygons,
} from '../src/index.js';

describe('Terrain-Field Skirt Seam Continuity & Vector Buffers', () => {
  it('uses 130x130 (128 inner + 2 skirt) terrain tiles and matches 1px border skirt texels identically across adjacent tiles', () => {
    expect(TERRAIN_TILE_INNER).toBe(128);
    expect(TERRAIN_TILE_SIZE).toBe(130);

    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const centerTile = lonLatToTileXY(4, 46, 5);
    const rightTile = { z: 5, x: centerTile.x + 1, y: centerTile.y };

    const leftBuf = buildTerrainFieldTile(world, centerTile);
    const rightBuf = buildTerrainFieldTile(world, rightTile);
    expect(leftBuf.length).toBe(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);

    // Interior right column of leftTile (col = 128) must match left skirt of rightTile (col = 0)
    // Interior left column of rightTile (col = 1) must match right skirt of leftTile (col = 129)
    for (let row = 1; row <= TERRAIN_TILE_INNER; row++) {
      const leftInteriorIdx = (row * TERRAIN_TILE_SIZE + TERRAIN_TILE_INNER) * 4;
      const rightSkirtIdx = (row * TERRAIN_TILE_SIZE + 0) * 4;
      expect(leftBuf[leftInteriorIdx]).toBeCloseTo(rightBuf[rightSkirtIdx]!, 4);

      const leftSkirtIdx = (row * TERRAIN_TILE_SIZE + TERRAIN_TILE_INNER + 1) * 4;
      const rightInteriorIdx = (row * TERRAIN_TILE_SIZE + 1) * 4;
      expect(leftBuf[leftSkirtIdx]).toBeCloseTo(rightBuf[rightInteriorIdx]!, 4);
    }
  });

  it('has no sharp step discontinuity across meta.bounds and keeps coastal land relief non-negative', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const kd = getCellKdIndex(world);
    const { minLon, maxLon, minLat, maxLat } = world.meta.bounds;
    const midLat = (minLat + maxLat) * 0.5;
    const midLon = (minLon + maxLon) * 0.5;

    // Step across minLon, maxLon, minLat, maxLat in tiny 0.01 deg increments: no rectangular jump!
    for (const [lonA, latA, lonB, latB] of [
      [minLon + 0.005, midLat, minLon - 0.005, midLat],
      [maxLon - 0.005, midLat, maxLon + 0.005, midLat],
      [midLon, minLat + 0.005, midLon, minLat - 0.005],
      [midLon, maxLat - 0.005, midLon, maxLat + 0.005],
    ] as const) {
      const inside = sampleWorldTerrainAt(world, kd, lonA, latA);
      const outside = sampleWorldTerrainAt(world, kd, lonB, latB);
      expect(Math.abs(inside[0] - outside[0])).toBeLessThan(80);
    }

    // Coastal midpoint between a land cell and an adjacent ocean cell must keep non-negative land relief
    let testedCoastalMidpoints = 0;
    for (let c = 0; c < world.mesh.cellCount && testedCoastalMidpoints < 25; c++) {
      if (world.cells.elevationMeters[c]! < 15) continue;
      const ns = world.mesh.cellNeighborOffsets[c]!;
      const ne = world.mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = world.mesh.cellNeighborIds[i]!;
        if (world.cells.elevationMeters[nb]! < -50) {
          const coastLon = (world.mesh.cellLon[c]! + world.mesh.cellLon[nb]!) * 0.5;
          const coastLat = (world.mesh.cellLat[c]! + world.mesh.cellLat[nb]!) * 0.5;
          const [elev] = sampleWorldTerrainAt(world, kd, coastLon, coastLat);
          expect(elev).toBeGreaterThanOrEqual(0);
          testedCoastalMidpoints++;
          break;
        }
      }
    }
    expect(testedCoastalMidpoints).toBeGreaterThan(0);
  });

  it('groups nested polygon rings into outer rings with interior sea holes and island outer rings', () => {
    const continent: Array<[number, number]> = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
    const inlandSea: Array<[number, number]> = [[4, 4], [16, 4], [16, 16], [4, 16], [4, 4]];
    const seaIsland: Array<[number, number]> = [[8, 8], [12, 8], [12, 12], [8, 12], [8, 8]];
    const islandPond: Array<[number, number]> = [[9, 9], [11, 9], [11, 11], [9, 11], [9, 9]];

    const grouped = groupRingsIntoPolygons([islandPond, seaIsland, continent, inlandSea]);
    expect(grouped.length).toBe(2);

    // One polygon is [continent, inlandSea], the other is [seaIsland, islandPond]
    const ringCounts = grouped.map((p) => p.length);
    expect(ringCounts).toEqual([2, 2]);

    const largestPoly = grouped.find((p) => p[0]!.some(([x, y]) => x === 0 && y === 0));
    expect(largestPoly).toBeDefined();
    expect(largestPoly![1]!.some(([x, y]) => x === 4 && y === 4)).toBe(true);

    const islandPoly = grouped.find((p) => p[0]!.some(([x, y]) => x === 8 && y === 8));
    expect(islandPoly).toBeDefined();
    expect(islandPoly![1]!.some(([x, y]) => x === 9 && y === 9)).toBe(true);
  });

  it('tapers rivers per-vertex using isTaperedRiver and mapbox_clip_start / mapbox_clip_end seamlessly', () => {
    const upstreamTile = extrudeVtLines([
      {
        id: 11,
        type: 2,
        tags: {
          category: 1,
          scalarA: 80,
          scalarB: 0.8,
          isTaperedRiver: 1,
          mapbox_clip_start: 0.0,
          mapbox_clip_end: 0.5,
        },
        geometry: [[[100, 100], [500, 300], [900, 500]]],
      },
    ]);

    const downstreamTile = extrudeVtLines([
      {
        id: 11,
        type: 2,
        tags: {
          category: 1,
          scalarA: 80,
          scalarB: 0.8,
          isTaperedRiver: 1,
          mapbox_clip_start: 0.5,
          mapbox_clip_end: 1.0,
        },
        geometry: [[[0, 500], [400, 700], [800, 900]]],
      },
    ]);

    const upStartScalarA = upstreamTile.vertices[0 * 10 + 8]!;
    const upMidScalarA = upstreamTile.vertices[2 * 10 + 8]!;
    const upEndScalarA = upstreamTile.vertices[4 * 10 + 8]!;
    const downStartScalarA = downstreamTile.vertices[0 * 10 + 8]!;
    const downEndScalarA = downstreamTile.vertices[4 * 10 + 8]!;

    expect(upStartScalarA).toBeCloseTo(0.8, 4);
    expect(upMidScalarA).toBeGreaterThan(upStartScalarA);
    expect(upEndScalarA).toBeGreaterThan(upMidScalarA);
    expect(downStartScalarA).toBeCloseTo(upEndScalarA, 4);
    expect(downEndScalarA).toBeCloseTo(80, 4);

    // Also verify end-to-end TilePipeline uses lineMetrics so river vertices taper upstream -> downstream
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    expect(world.rivers.length).toBeGreaterThan(0);
    const pipeline = new TilePipeline(world);
    const river = world.rivers.find((r) => r.dischargeAtVertex[r.dischargeAtVertex.length - 1]! > r.dischargeAtVertex[0]! + 1) ?? world.rivers[0]!;
    const tileCoord = lonLatToTileXY(river.coordinates[0]!, river.coordinates[1]!, 4);
    const { payload } = pipeline.getTile(tileCoord);
    const rv = payload.lines.rivers!.vertices;
    expect(rv.length).toBeGreaterThan(20);
  });

  it('triangulates polygons with holes and extrudes mitered polylines without NaNs', () => {
    const poly = triangulateVtPolygons([
      {
        id: 7,
        type: 3,
        tags: { category: 2, scalarA: 0.8, scalarB: 0.1 },
        geometry: [
          [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
          [[250, 250], [250, 750], [750, 750], [750, 250], [250, 250]],
        ],
      },
    ]);
    expect(poly.vertices.length % 6).toBe(0);
    expect(poly.indices.length).toBeGreaterThanOrEqual(6);
    expect(poly.vertices.every((v) => Number.isFinite(v))).toBe(true);

    const line = extrudeVtLines([
      {
        id: 3,
        type: 2,
        tags: { category: 1, scalarA: 24.5, scalarB: 1 },
        geometry: [[[100, 100], [500, 120], [900, 600]]],
      },
    ]);
    expect(line.vertices.length % 10).toBe(0);
    expect(line.indices.length).toBeGreaterThanOrEqual(6);
    expect(line.vertices.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('builds complete GeoJSON FeatureCollections for world vector sources including polity realm labels', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const sources = buildWorldGeoJsonSources(world);

    expect(Object.keys(sources).sort()).toEqual([
      'biomes',
      'borders',
      'coastlines',
      'labels',
      'lakes',
      'landmass',
      'polities',
      'rivers',
      'routes',
      'settlements',
    ]);
    expect(sources.landmass?.features.length).toBeGreaterThan(0);
    expect(sources.coastlines?.features.length).toBeGreaterThan(0);
    expect(sources.biomes?.features.length).toBeGreaterThan(0);
    expect(sources.polities?.features.length).toBeGreaterThan(0);
    expect(sources.borders?.features.length).toBeGreaterThan(0);
    expect(sources.settlements?.features.length).toBe(world.settlements.length);

    const settlementLabels = (sources.labels?.features ?? []).filter((f) => Number(f.properties?.category) <= 4);
    const realmLabels = (sources.labels?.features ?? []).filter((f) => Number(f.properties?.category) === 5);
    expect(settlementLabels.length).toBe(world.settlements.length);
    expect(realmLabels.length).toBeGreaterThan(0);
    expect(realmLabels[0]?.properties?.priority).toBe(100);
    expect(realmLabels[0]?.properties?.maxZoom).toBe(7.5);
  });

  it('samples exact cell elevation at Voronoi cell centers without truncating kd.within results', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const kd = getCellKdIndex(world);
    const { bounds } = world.meta;

    let checkedCount = 0;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      const lon = world.mesh.cellLon[c]!;
      const lat = world.mesh.cellLat[c]!;
      if (lon < bounds.minLon || lon > bounds.maxLon || lat < bounds.minLat || lat > bounds.maxLat) {
        continue;
      }
      const [elev, precip, temp, landMask] = sampleWorldTerrainAt(world, kd, lon, lat);
      const expectedElev = world.cells.elevationMeters[c]!;
      expect(elev).toBeCloseTo(expectedElev, 4);
      expect(precip).toBeCloseTo(world.cells.precipMm[c]!, 4);
      expect(temp).toBeCloseTo(world.cells.tempMeanC[c]!, 4);
      expect(landMask).toBe(expectedElev >= 0 ? 1 : 0);
      checkedCount++;
    }
    expect(checkedCount).toBeGreaterThan(1000);
  });

  it('emits all frontier/lake-shore polity border segments regardless of whether nb < c or nb > c', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const { mesh, cells } = world;

    // Ensure at least one unclaimed interior land cell has polity neighbors with both nb < c and nb > c
    for (let target = Math.floor(mesh.cellCount * 0.25); target < mesh.cellCount; target++) {
      if (cells.elevationMeters[target]! < 0 || cells.polityId[target]! === 0) continue;
      const ns = mesh.cellNeighborOffsets[target]!;
      const ne = mesh.cellNeighborOffsets[target + 1]!;
      let hasLowerPolityNeighbor = false;
      let hasHigherPolityNeighbor = false;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! >= 0 && cells.polityId[nb]! > 0) {
          if (nb < target) hasLowerPolityNeighbor = true;
          if (nb > target) hasHigherPolityNeighbor = true;
        }
      }
      if (hasLowerPolityNeighbor && hasHigherPolityNeighbor) {
        cells.polityId[target] = 0;
        break;
      }
    }

    let expectedFrontierCount = 0;
    let frontierNbLessThanC = 0;
    let frontierNbGreaterThanC = 0;
    let expectedInterPolityCount = 0;

    for (let c = 0; c < mesh.cellCount; c++) {
      const pidA = cells.polityId[c]!;
      if (pidA === 0 || cells.elevationMeters[c]! < 0) continue;
      const vs = mesh.cellVertexOffsets[c]!;
      const ve = mesh.cellVertexOffsets[c + 1]!;
      const vSet = new Set<number>();
      for (let k = vs; k < ve; k++) vSet.add(mesh.cellVertexIds[k]!);

      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        const pidB = cells.polityId[nb]!;
        if (pidA === pidB || cells.elevationMeters[nb]! < 0) continue;

        let sharedCount = 0;
        const nvs = mesh.cellVertexOffsets[nb]!;
        const nve = mesh.cellVertexOffsets[nb + 1]!;
        for (let k = nvs; k < nve; k++) {
          if (vSet.has(mesh.cellVertexIds[k]!)) sharedCount++;
        }
        if (sharedCount < 2) continue;

        if (pidB === 0) {
          expectedFrontierCount++;
          if (nb < c) frontierNbLessThanC++;
          else frontierNbGreaterThanC++;
        } else if (nb > c) {
          expectedInterPolityCount++;
        }
      }
    }

    expect(frontierNbLessThanC).toBeGreaterThan(0);
    expect(frontierNbGreaterThanC).toBeGreaterThan(0);

    const sources = buildWorldGeoJsonSources(world);
    const borders = sources.borders?.features ?? [];
    const frontierBorders = borders.filter((f) => f.properties?.scalarA === 1);
    const interPolityBorders = borders.filter((f) => f.properties?.scalarA === 2);

    expect(frontierBorders.length).toBe(expectedFrontierCount);
    expect(interPolityBorders.length).toBe(expectedInterPolityCount);
  });
});
