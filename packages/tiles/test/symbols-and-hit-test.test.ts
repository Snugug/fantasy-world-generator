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
  it('packs ASCII SDF glyphs plus analytical burg markers and culls overlapping label quads', () => {
    const atlas = buildSdfGlyphAtlas('ABCDEFGHWaterdeep ');
    expect(atlas.baseFontSize).toBe(24);
    expect(atlas.width).toBeGreaterThan(0);
    expect(atlas.height).toBeGreaterThan(0);
    expect(atlas.alphaTexels.length).toBe(atlas.width * atlas.height);
    expect(atlas.glyphs['W']).toBeDefined();
    expect(atlas.glyphs['\uE000']?.width).toBe(28);
    expect(atlas.glyphs['\uE001']?.width).toBe(28);

    // Two labels at identical position: only the higher-priority capital (1 burg icon + 9 chars = 10 quads) survives rbush culling
    const symbols = layoutTileSymbols(
      [
        { id: 1, type: 1, tags: { name: 'Waterdeep', category: 4 }, geometry: [[2048, 2048]] },
        { id: 2, type: 1, tags: { name: 'Waterdeep', category: 1 }, geometry: [[2048, 2048]] },
      ],
      atlas,
    );
    expect(symbols.vertices.length % 10).toBe(0);
    const totalQuads = symbols.indices.length / 6;
    expect(totalQuads).toBe(1 + 'Waterdeep'.length);
    // Verify surviving quads carry the higher-priority category (4)
    expect(symbols.vertices[8]).toBe(4);
    expect(symbols.vertices[9]).toBe(4);
  });

  it('progressively reveals Realm titles, Capitals, Municipal towns, and Villages across zoom levels', () => {
    const atlas = buildSdfGlyphAtlas('VALENORCapTownVil ');
    const features = [
      { id: 10, type: 1 as const, tags: { name: 'VALENOR', category: 5, priority: 100, minZoom: 0, maxZoom: 7.5 }, geometry: [[500, 500]] as Array<[number, number]> },
      { id: 1, type: 1 as const, tags: { name: 'Cap', category: 4, priority: 40 }, geometry: [[1500, 1500]] as Array<[number, number]> },
      { id: 2, type: 1 as const, tags: { name: 'Town', category: 2, priority: 20 }, geometry: [[2500, 2500]] as Array<[number, number]> },
      { id: 3, type: 1 as const, tags: { name: 'Vil', category: 1, priority: 10 }, geometry: [[3500, 3500]] as Array<[number, number]> },
    ];

    // At z4: Realm title (7 chars) + Capital (1 icon + 3 chars) + Municipal (1 icon dot, no text) + Village (0) = 12 quads
    const z4 = layoutTileSymbols(features, atlas, 4);
    expect(z4.indices.length / 6).toBe('VALENOR'.length + (1 + 'Cap'.length) + 1);

    // At z5: Municipal town label ('Town') + Village icon dot appear
    const z5 = layoutTileSymbols(features, atlas, 5);
    expect(z5.indices.length / 6).toBe('VALENOR'.length + (1 + 'Cap'.length) + (1 + 'Town'.length) + 1);

    // At z7: Village label ('Vil') appears too
    const z7 = layoutTileSymbols(features, atlas, 7);
    expect(z7.indices.length / 6).toBe(
      'VALENOR'.length + (1 + 'Cap'.length) + (1 + 'Town'.length) + (1 + 'Vil'.length),
    );

    // At z8: macro Realm title hides (even without explicit maxZoom) while all settlement icons & labels remain
    const featuresWithoutRealmMaxZoom = [
      { id: 10, type: 1 as const, tags: { name: 'VALENOR', category: 5, priority: 100 }, geometry: [[500, 500]] as Array<[number, number]> },
      ...features.slice(1),
    ];
    const z8 = layoutTileSymbols(featuresWithoutRealmMaxZoom, atlas, 8);
    expect(z8.indices.length / 6).toBe((1 + 'Cap'.length) + (1 + 'Town'.length) + (1 + 'Vil'.length));

    // Verify upgraded settlement fontSizes (15.5, 13.5, 12.2, 11.4), baseFontSize scaling, and zoomGrow RBush collision culling
    const customAtlas36 = { ...atlas, baseFontSize: 36 };
    const scaled36 = layoutTileSymbols(
      [
        { id: 1, type: 1, tags: { name: 'Cap', category: 4 }, geometry: [[1000, 1000]] },
        { id: 2, type: 1, tags: { name: 'Prov', category: 3 }, geometry: [[2000, 1000]] },
        { id: 3, type: 1, tags: { name: 'Town', category: 2 }, geometry: [[1000, 2500]] },
        { id: 4, type: 1, tags: { name: 'Vil', category: 1 }, geometry: [[2000, 2500]] },
      ],
      customAtlas36,
      7,
    );
    const fontSizes = new Set<number>();
    for (let i = 0; i < scaled36.vertices.length; i += 10) {
      fontSizes.add(Number(scaled36.vertices[i + 6]!.toFixed(1)));
    }
    expect(fontSizes.has(15.5)).toBe(true);
    expect(fontSizes.has(13.5)).toBe(true);
    expect(fontSizes.has(12.2)).toBe(true);
    expect(fontSizes.has(11.4)).toBe(true);

    // Nearby settlement labels that fit at z4 get culled at z10 as zoomGrow expands RBush labelBox
    const closePair = [
      { id: 1, type: 1 as const, tags: { name: 'VALENOR', category: 4, priority: 40 }, geometry: [[1800, 2000]] as Array<[number, number]> },
      { id: 2, type: 1 as const, tags: { name: 'VALENOR', category: 3, priority: 30 }, geometry: [[2450, 2000]] as Array<[number, number]> },
    ];
    const z4Close = layoutTileSymbols(closePair, atlas, 4);
    const z10Close = layoutTileSymbols(closePair, atlas, 10);
    expect(z4Close.indices.length / 6).toBe(2 * (1 + 'VALENOR'.length));
    expect(z10Close.indices.length / 6).toBeLessThan(z4Close.indices.length / 6);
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
      'map-ocean',
      'polities',
      'settlements',
    ]);
    expect(Object.keys(payload.lines).sort()).toEqual([
      'airships',
      'borders',
      'coastlines',
      'map-frame',
      'rails',
      'rivers',
      'routes',
      'teleportation',
    ]);
    expect(Object.keys(payload.symbols)).toEqual(['labels']);
    expect(transferables.length).toBeGreaterThan(0);
    // Transferable ArrayBuffers must be non-empty and unique (no duplicate buffers)
    expect(new Set(transferables).size).toBe(transferables.length);
    expect(transferables.every((b) => b.byteLength > 0)).toBe(true);

    // Hit-test rail/airship/teleportation routes whose curved coordinates have more vertices than cellPath
    const c0 = world.settlements[0]!;
    const c1 = world.settlements[1]!;
    const midLon = (c0.lon + c1.lon) * 0.5 + 0.25;
    const midLat = (c0.lat + c1.lat) * 0.5 + 0.25;
    world.routes.push({
      id: 9999,
      medium: 'airship',
      surface: null,
      cellPath: new Uint32Array([c0.cellId, c1.cellId]),
      coordinates: new Float32Array([c0.lon, c0.lat, midLon, midLat, c1.lon, c1.lat]),
      fromSettlementId: c0.id,
      toSettlementId: c1.id,
      traffic: { trade: 10, administrative: 2, pilgrimage: 0, military: 0 },
      pinned: false,
    });
    const spatialWithAirship = new SpatialQueryEngine(world);
    const airHit = spatialWithAirship.queryFeaturesAt(midLon, midLat, 10);
    expect(airHit.route?.id).toBe(9999);
    expect(airHit.route?.medium).toBe('airship');
  });
});
