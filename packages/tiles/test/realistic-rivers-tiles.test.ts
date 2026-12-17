import { describe, expect, it } from 'vitest';
import { generateWorld } from '@fantasy-maps/worldgen';
import { lonLatToTileXY } from '@fantasy-maps/core';
import { buildWorldGeoJsonSources, extrudeVtLines, SpatialQueryEngine, TilePipeline } from '../src/index.js';
import { nearestDrawnSegmentMeters, tileBundle } from './helpers/wasm-tiles.js';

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
        const compiled = tileBundle(world, { z: 1, x, y });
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

    // Every river mouth on the sea leaves the coastline open across its whole width.
    const radius = world.meta.planetRadiusMeters;
    const mPerDegLat = (radius * Math.PI) / 180;
    const mouths = world.rivers.flatMap((r) => [r, ...(r.channels ?? [])]).filter((r) => r.mouthWaterbodyId === 0 && r.mouthOpeningSpan);
    const closed: string[] = [];
    let checked = 0;
    for (const r of mouths) {
      const [[lx, ly], [rx, ry]] = r.mouthOpeningSpan!;
      const midLon = (lx + rx) / 2;
      const midLat = (ly + ry) / 2;
      const halfSpan = Math.hypot((rx - lx) * mPerDegLat * Math.cos((midLat * Math.PI) / 180), (ry - ly) * mPerDegLat) / 2;
      if (halfSpan < 8) continue; // narrower mouths are drawn as a line, the coast unbroken
      checked++;
      const coord = lonLatToTileXY(midLon, midLat, 14);
      const coasts = tileBundle(world, coord).staticVectors.lines.coastlines;
      const gap = nearestDrawnSegmentMeters(coasts, coord, midLon, midLat, 1, radius);
      if (gap < halfSpan * 0.95) closed.push(`mouth at ${midLon},${midLat}: coast ${gap.toFixed(1)} m from the middle, half-width ${halfSpan.toFixed(1)} m`);
    }
    expect(checked).toBeGreaterThan(0);
    expect(closed).toEqual([]);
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

    // Find a river polygon with an island hole and verify a point on the island does NOT falsely hit the river
    const riverWithIsland = world.rivers.find((r) =>
      r.waterPolygons?.some((p) => p.islands.length > 0),
    );
    if (riverWithIsland) {
      const poly = riverWithIsland.waterPolygons!.find((p) => p.islands.length > 0)!;
      const [cx, cy] = pointInsideRing(poly.islands[0]!);
      const hitIsland = engine.queryFeaturesAt(cx, cy, 12);
      expect(hitIsland.river).toBeNull();
    }
  });
});

/**
 * A point inside the flat `[lon, lat, ...]` ring: the middle of the first span the ring encloses
 * along the line of latitude halfway up it (a bar island is often curved, so the mean of its
 * vertices can lie in the channel beside it).
 */
function pointInsideRing(ring: ArrayLike<number>): [number, number] {
  const n = ring.length >> 1;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    minY = Math.min(minY, ring[i * 2 + 1]!);
    maxY = Math.max(maxY, ring[i * 2 + 1]!);
  }
  const y = (minY + maxY) / 2;
  const xs: number[] = [];
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const [xi, yi, xj, yj] = [ring[i * 2]!, ring[i * 2 + 1]!, ring[j * 2]!, ring[j * 2 + 1]!];
    if (yi > y !== yj > y) xs.push(xi + ((xj - xi) * (y - yi)) / (yj - yi));
  }
  xs.sort((a, b) => a - b);
  return [(xs[0]! + xs[1]!) / 2, y];
}
