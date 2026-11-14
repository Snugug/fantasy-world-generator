import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildTerrainFieldTile,
  buildWorldGeoJsonSources,
  extrudeVtLines,
  getCellKdIndex,
  sampleWorldTerrainAt,
  TERRAIN_TILE_SIZE,
  triangulateVtPolygons,
} from '../src/index.js';

describe('Terrain-Field Skirt Seam Continuity & Vector Buffers', () => {
  it('matches 1px border skirt texels identically across adjacent horizontal tiles', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const centerTile = lonLatToTileXY(4, 46, 5);
    const rightTile = { z: 5, x: centerTile.x + 1, y: centerTile.y };

    const leftBuf = buildTerrainFieldTile(world, centerTile);
    const rightBuf = buildTerrainFieldTile(world, rightTile);
    expect(leftBuf.length).toBe(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);

    // Interior right column of leftTile (col = 64) must match left skirt of rightTile (col = 0)
    // Interior left column of rightTile (col = 1) must match right skirt of leftTile (col = 65)
    for (let row = 1; row <= 64; row++) {
      const leftInteriorIdx = (row * TERRAIN_TILE_SIZE + 64) * 4;
      const rightSkirtIdx = (row * TERRAIN_TILE_SIZE + 0) * 4;
      expect(leftBuf[leftInteriorIdx]).toBeCloseTo(rightBuf[rightSkirtIdx]!, 4);

      const leftSkirtIdx = (row * TERRAIN_TILE_SIZE + 65) * 4;
      const rightInteriorIdx = (row * TERRAIN_TILE_SIZE + 1) * 4;
      expect(leftBuf[leftSkirtIdx]).toBeCloseTo(rightBuf[rightInteriorIdx]!, 4);
    }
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

  it('builds complete GeoJSON FeatureCollections for world vector sources', () => {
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
    expect(sources.labels?.features.length).toBe(world.settlements.length);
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
