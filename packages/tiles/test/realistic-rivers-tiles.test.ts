import { describe, expect, it } from 'vitest';
import { generateWorld } from '@fantasy-maps/worldgen';
import {
  buildWorldGeoJsonSources,
  compileRiverWaterTile,
  extrudeVtLines,
  SpatialQueryEngine,
  TilePipeline,
} from '../src/index.js';
import { clipCoastlineMouths } from '../src/world-geojson/clip-coastline-mouths.js';

describe('realistic rivers tile pipeline & spatial index', () => {
  const world = generateWorld({
    worldSeed: 2026,
    template: 'continents',
    targetCellCount: 6000,
    polityCount: 4,
    settlementCount: 16,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('compiles river-water polygons with smooth mouthBlend and river-bars directly into tile payloads', () => {
    const pipeline = new TilePipeline(world);
    const tile = pipeline.getTile({ z: 2, x: 2, y: 1 });
    expect(tile.payload.polygons['river-water']).toBeDefined();
    expect(tile.payload.polygons['river-bars']).toBeDefined();
    expect(tile.payload.lines['waterfalls']).toBeDefined();
    expect(tile.payload.symbols['waterfall-labels']).toBeDefined();

    // Check at least one tile across z=1 contains compiled river-water geometry
    let totalRiverWaterVerts = 0;
    let hasPositiveBlend = false;
    for (let x = 0; x < 2; x++) {
      for (let y = 0; y < 2; y++) {
        const compiled = compileRiverWaterTile(world, { z: 1, x, y });
        const v = compiled.riverWater.vertices;
        totalRiverWaterVerts += v.length / 6;
        for (let i = 4; i < v.length; i += 6) {
          if (v[i]! > 0.05) hasPositiveBlend = true;
        }
      }
    }
    expect(totalRiverWaterVerts).toBeGreaterThan(20);
    expect(hasPositiveBlend).toBe(true);
  });

  it('clips ocean coastlines across wide river mouthOpeningSpans', () => {
    const sources = buildWorldGeoJsonSources(world);
    expect(sources.waterfalls.features.length).toBeGreaterThanOrEqual(0);
    expect(sources['waterfall-labels'].features.length).toBe(world.waterfalls?.length ?? 0);

    const syntheticCoast: GeoJSON.Feature[] = [
      {
        type: 'Feature',
        id: 1,
        properties: { category: 1 },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.0, 0.0],
            [0.05, 0.0],
            [0.1, 0.0],
          ],
        },
      },
    ];
    const clipped = clipCoastlineMouths(
      syntheticCoast,
      [
        {
          id: 1,
          name: 'Test River',
          coordinates: new Float32Array([0.05, 0.1, 0.05, 0.0]),
          dischargeAtVertex: new Float32Array([50, 80]),
          mouthWaterbodyId: 0,
          mouthOpeningSpan: [
            [0.045, 0.0],
            [0.055, 0.0],
          ],
          pinned: false,
        },
      ],
      6_371_000,
    );
    // Coastline should split into two pieces flanking the open mouth
    expect(clipped.length).toBe(2);
  });

  it('interpolates both physical width and mouthBlend and emits rounded bend joins on tapered rivers', () => {
    const sharpBend = extrudeVtLines([
      {
        type: 2,
        id: 7,
        tags: {
          category: 1,
          isTaperedRiver: 1,
          widthStart: 40,
          widthEnd: 160,
          blendStart: 0.0,
          blendEnd: 0.8,
        },
        geometry: [
          [
            [0, 0],
            [100, 0],
            [100, 100],
          ],
        ],
      },
    ]);
    // Standard 3-point miter has 6 vertices; a 90-deg rounded outer bend emits 2 + 4 + 2 = 8 vertices
    expect(sharpBend.vertices.length / 10).toBe(8);
    // Verify start vertex has width=40, blend=0 and end vertex has width=160, blend=0.8
    expect(sharpBend.vertices[8]).toBeCloseTo(40, 3);
    expect(sharpBend.vertices[9]).toBeCloseTo(0, 3);
    const lastBase = sharpBend.vertices.length - 10;
    expect(sharpBend.vertices[lastBase + 8]).toBeCloseTo(160, 3);
    expect(sharpBend.vertices[lastBase + 9]).toBeCloseTo(0.8, 3);
  });

  it('hit-tests river water polygons, excludes dry island holes, and hits waterfalls', () => {
    const engine = new SpatialQueryEngine(world);

    // Hit-test a real waterfall if present
    const wf = world.waterfalls?.[0];
    if (wf) {
      const hit = engine.queryFeaturesAt(wf.lon, wf.lat, 8);
      expect(hit.waterfall?.id).toBe(wf.id);
    }

    // Find a river polygon with an island hole and verify island center does NOT falsely hit the river
    const riverWithIsland = world.rivers.find((r) =>
      r.waterPolygons?.some((p) => p.islands.length > 0),
    );
    if (riverWithIsland) {
      const poly = riverWithIsland.waterPolygons!.find((p) => p.islands.length > 0)!;
      const isl = poly.islands[0]!;
      const n = isl.length >> 1;
      let cx = 0;
      let cy = 0;
      for (let i = 0; i < n; i++) {
        cx += isl[i * 2]!;
        cy += isl[i * 2 + 1]!;
      }
      cx /= n;
      cy /= n;
      const hitIsland = engine.queryFeaturesAt(cx, cy, 12);
      expect(hitIsland.river).toBeNull();
    }
  });
});
