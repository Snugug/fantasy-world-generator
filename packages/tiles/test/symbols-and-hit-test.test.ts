import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildSdfGlyphAtlas,
  layoutTileSymbols,
  SpatialQueryEngine,
  TilePipeline,
} from '../src/index.js';

describe('SDF Glyph Atlas, Collision-Culled Symbols, Spatial Hit-Test & TilePipeline', () => {
  it('packs ASCII SDF glyphs and culls overlapping label quads', () => {
    const atlas = buildSdfGlyphAtlas('ABCDEFGHWaterdeep ');
    expect(atlas.width).toBeGreaterThan(0);
    expect(atlas.height).toBeGreaterThan(0);
    expect(atlas.alphaTexels.length).toBe(atlas.width * atlas.height);
    expect(atlas.glyphs['W']).toBeDefined();

    // Two labels at identical position: only the higher-priority one survives rbush culling
    const symbols = layoutTileSymbols(
      [
        { id: 1, type: 1, tags: { name: 'Waterdeep', category: 4 }, geometry: [[2048, 2048]] },
        { id: 2, type: 1, tags: { name: 'Waterdeep', category: 1 }, geometry: [[2048, 2048]] },
      ],
      atlas,
    );
    expect(symbols.vertices.length % 10).toBe(0);
    const charQuads = symbols.indices.length / 6;
    expect(charQuads).toBe('Waterdeep'.length);
    // Verify surviving quads carry the higher-priority category (4)
    expect(symbols.vertices[8]).toBe(4);
    expect(symbols.vertices[9]).toBe(4);
  });

  it('answers queryFeaturesAt in <1ms and compiles full Transferable tile payloads', () => {
    const world = generateWorld({ worldSeed: 88, targetCellCount: 2000, polityCount: 5, settlementCount: 30 });
    const spatial = new SpatialQueryEngine(world);
    const targetCity = world.settlements[0]!;

    // Warm up JIT once, then measure query latency
    spatial.queryFeaturesAt(targetCity.lon, targetCity.lat, 10);
    const t0 = performance.now();
    const hit = spatial.queryFeaturesAt(targetCity.lon, targetCity.lat, 10);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(1);
    expect(hit.settlement?.id).toBe(targetCity.id);
    expect(hit.cellId).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(hit.elevationMeters)).toBe(true);
    expect(hit.biome).toBeDefined();

    // River & route segment hit-testing
    if (world.rivers.length > 0) {
      const river = world.rivers[0]!;
      const rLon = river.coordinates[0]!;
      const rLat = river.coordinates[1]!;
      const rHit = spatial.queryFeaturesAt(rLon, rLat, 10);
      expect(rHit.river).not.toBeNull();
    }
    if (world.routes.length > 0) {
      const route = world.routes[0]!;
      const rtLon = route.coordinates[0]!;
      const rtLat = route.coordinates[1]!;
      const rtHit = spatial.queryFeaturesAt(rtLon, rtLat, 10);
      expect(rtHit.route).not.toBeNull();
    }

    const pipeline = new TilePipeline(world);
    const coord = lonLatToTileXY(targetCity.lon, targetCity.lat, 6);
    const { payload, transferables } = pipeline.getTile(coord);
    expect(payload.terrainField.length).toBeGreaterThan(0);
    expect(Object.keys(payload.polygons).sort()).toEqual([
      'biomes',
      'lakes',
      'landmass',
      'polities',
      'settlements',
    ]);
    expect(Object.keys(payload.lines).sort()).toEqual([
      'borders',
      'coastlines',
      'rivers',
      'routes',
    ]);
    expect(Object.keys(payload.symbols)).toEqual(['labels']);
    expect(transferables.length).toBeGreaterThan(0);
    // Transferable ArrayBuffers must be non-empty and unique (no duplicate buffers)
    expect(new Set(transferables).size).toBe(transferables.length);
    expect(transferables.every((b) => b.byteLength > 0)).toBe(true);
  });
});
