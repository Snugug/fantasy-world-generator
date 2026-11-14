import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildTerrainFieldTile,
  buildWorldGeoJsonSources,
  extrudeVtLines,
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
});
