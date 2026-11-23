import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  dequantizeCityMeters,
  localMetersToLonLat,
  lonLatToTileXY,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, synthesizeSettlementGeometry } from '@fantasy-maps/generator';
import {
  buildSettlementBBoxIndex,
  buildWorldGeoJsonSources,
  clipPolygonToRect,
  clipPolylineToRect,
  compileCityTileLayers,
  SpatialQueryEngine,
  TilePipeline,
  triangulateVtPolygons,
} from '../src/index.js';

function centroidOfQuantizedRing(ring: Int16Array): [number, number] {
  const n = ring.length >>> 1;
  if (n === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += dequantizeCityMeters(ring[i * 2]!);
    sy += dequantizeCityMeters(ring[i * 2 + 1]!);
  }
  return [sx / n, sy / n];
}

function pointInRing2D(x: number, y: number, ring: Int16Array): boolean {
  const n = ring.length >>> 1;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = dequantizeCityMeters(ring[i * 2]!);
    const yi = dequantizeCityMeters(ring[i * 2 + 1]!);
    const xj = dequantizeCityMeters(ring[j * 2]!);
    const yj = dequantizeCityMeters(ring[j * 2 + 1]!);
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

describe('City-Level Tile Compilation & Micro Hit-Testing', () => {
  const world = generateWorld({
    worldSeed: 73,
    targetCellCount: 1800,
    polityCount: 5,
    settlementCount: 28,
  });

  const cachedResolver = (state: WorldState, settlement: Settlement): RealizedSettlementGeometry => {
    if (!settlement.realizedGeometry) {
      settlement.realizedGeometry = synthesizeSettlementGeometry(state, settlement);
    }
    return settlement.realizedGeometry;
  };

  it('omits coarse settlements GeoJSON blobs from macro vector sources', () => {
    const sources = buildWorldGeoJsonSources(world);
    expect('settlements' in sources).toBe(false);
    expect(sources['city-labels'].features.length).toBe(world.settlements.length);
  });

  it('seeds the SDF glyph atlas with all localized architectural diacritics and punctuation', () => {
    const pipeline = new TilePipeline(world, undefined, cachedResolver);
    for (const ch of ARCHITECTURAL_LABEL_EXTRA_CHARS) {
      expect(pipeline.glyphAtlas.glyphs[ch], `missing glyph for '${ch}'`).toBeDefined();
    }
  });

  it('keeps city layers empty below z7, emits major roads at z7..z8, and compiles full z10..z20 layers with <12ms z16 compile', () => {
    const target = [...world.settlements].sort((a, b) => b.population - a.population)[0]!;
    expect(target).toBeDefined();
    // Ensure a crisp clean resolution test starting uncached for compile timing
    target.realizedGeometry = null;

    const pipeline = new TilePipeline(world, undefined, cachedResolver);

    const z6 = lonLatToTileXY(target.lon, target.lat, 6);
    const z6Payload = pipeline.getTile(z6).payload;
    expect(z6Payload.polygons['city-ground']!.vertices.length).toBe(0);
    expect(z6Payload.polygons['city-buildings']!.vertices.length).toBe(0);
    expect(z6Payload.lines['city-streets']!.vertices.length).toBe(0);
    expect(z6Payload.lines['city-details']!.vertices.length).toBe(0);
    expect(z6Payload.symbols['city-micro-labels']!.vertices.length).toBe(0);

    // At z8 (city emergence): major roads appear without heavy building/outline detail
    const z8 = lonLatToTileXY(target.lon, target.lat, 8);
    const z8Payload = pipeline.getTile(z8).payload;
    expect(z8Payload.lines['city-streets']!.vertices.length).toBeGreaterThan(0);
    expect(z8Payload.polygons['city-buildings']!.vertices.length).toBe(0);
    expect(z8Payload.lines['city-details']!.vertices.length).toBe(0);
    expect(z8Payload.symbols['city-micro-labels']!.vertices.length).toBe(0);

    const z10 = lonLatToTileXY(target.lon, target.lat, 10);
    const z10Payload = pipeline.getTile(z10).payload;
    expect(z10Payload.polygons['city-ground']!.vertices.length).toBeGreaterThan(0);
    expect(z10Payload.polygons['city-buildings']!.vertices.length).toBeGreaterThan(0);
    expect(z10Payload.lines['city-streets']!.vertices.length).toBeGreaterThan(0);

    const bboxIdx = buildSettlementBBoxIndex(world);
    for (const z of [12, 15, 16, 20]) {
      const coord = lonLatToTileXY(target.lon, target.lat, z);
      const { payload } = pipeline.getTile(coord);

      if (z === 16) {
        // Warm once then take median across 3 compiles to filter out GC/worker scheduling jitter
        compileCityTileLayers(world, coord, bboxIdx, pipeline.glyphAtlas, cachedResolver);
        const samples: number[] = [];
        for (let s = 0; s < 3; s++) {
          const tCity0 = performance.now();
          compileCityTileLayers(world, coord, bboxIdx, pipeline.glyphAtlas, cachedResolver);
          samples.push(performance.now() - tCity0);
        }
        samples.sort((a, b) => a - b);
        expect(samples[1]!).toBeLessThan(12);
      }

      expect(payload.polygons['city-ground']!.vertices.length).toBeGreaterThan(0);
      expect(payload.polygons['city-buildings']!.vertices.length).toBeGreaterThan(0);
      expect(payload.lines['city-streets']!.vertices.length).toBeGreaterThan(0);
      expect(payload.lines['city-details']!.vertices.length).toBeGreaterThan(0);
      if (z >= 14) {
        expect(payload.symbols['city-micro-labels']!.vertices.length).toBeGreaterThan(0);
      } else {
        expect(payload.symbols['city-micro-labels']!.vertices.length).toBe(0);
      }

      for (const polyKey of ['city-ground', 'city-water', 'city-buildings'] as const) {
        const verts = payload.polygons[polyKey]!.vertices;
        const idx = payload.polygons[polyKey]!.indices;
        for (let i = 0; i < verts.length; i++) {
          expect(Number.isFinite(verts[i]!)).toBe(true);
        }
        for (let t = 0; t + 2 < idx.length; t += 3) {
          const i0 = idx[t]! * 6;
          const i1 = idx[t + 1]! * 6;
          const i2 = idx[t + 2]! * 6;
          const x0 = verts[i0]!,
            y0 = verts[i0 + 1]!;
          const x1 = verts[i1]!,
            y1 = verts[i1 + 1]!;
          const x2 = verts[i2]!,
            y2 = verts[i2 + 1]!;
          const area2 = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
          expect(area2).toBeGreaterThan(1e-6);
        }
      }
    }
  });

  it('clips polygons with courtyard holes and polylines across tile boundaries without NaN or zero-area triangles', () => {
    // Building courtyard straddling the right tile seam at x = 4096 (tile clip rect max = 4224, split cleanly at x = 4096)
    const outer: Array<[number, number]> = [
      [3950, 1900],
      [4240, 1900],
      [4240, 2200],
      [3950, 2200],
      [3950, 1900],
    ];
    const hole: Array<[number, number]> = [
      [4020, 1980],
      [4020, 2120],
      [4170, 2120],
      [4170, 1980],
      [4020, 1980],
    ];

    const leftOuter = clipPolygonToRect(outer, -128, -128, 4096, 4224, true);
    const leftHole = clipPolygonToRect(hole, -128, -128, 4096, 4224, false);
    const rightOuter = clipPolygonToRect(outer, 4096, -128, 4352, 4224, true);
    const rightHole = clipPolygonToRect(hole, 4096, -128, 4352, 4224, false);

    expect(leftOuter).not.toBeNull();
    expect(leftHole).not.toBeNull();
    expect(rightOuter).not.toBeNull();
    expect(rightHole).not.toBeNull();

    const tri = triangulateVtPolygons([
      { id: 1, type: 3, tags: { category: 0, scalarA: 21, scalarB: 130 }, geometry: [leftOuter!, leftHole!] },
      { id: 2, type: 3, tags: { category: 0, scalarA: 21, scalarB: 130 }, geometry: [rightOuter!, rightHole!] },
    ]);
    expect(tri.indices.length).toBeGreaterThanOrEqual(6);
    for (let i = 0; i < tri.vertices.length; i++) {
      expect(Number.isFinite(tri.vertices[i]!)).toBe(true);
    }
    for (let t = 0; t + 2 < tri.indices.length; t += 3) {
      const a = tri.indices[t]! * 6;
      const b = tri.indices[t + 1]! * 6;
      const c = tri.indices[t + 2]! * 6;
      const area2 = Math.abs(
        (tri.vertices[b]! - tri.vertices[a]!) * (tri.vertices[c + 1]! - tri.vertices[a + 1]!) -
          (tri.vertices[c]! - tri.vertices[a]!) * (tri.vertices[b + 1]! - tri.vertices[a + 1]!),
      );
      expect(area2).toBeGreaterThan(1e-6);
    }

    // U-shaped street exiting and re-entering across x = 4096 should split into 2 continuous clipped runs
    const street: Array<[number, number]> = [
      [3900, 1000],
      [4200, 1000],
      [4200, 1300],
      [3900, 1300],
    ];
    const runs = clipPolylineToRect(street, 0, 0, 4096, 4096);
    expect(runs.length).toBe(2);
    expect(runs[0]![1]![0]).toBeCloseTo(4096, 4);
    expect(runs[1]![0]![0]).toBeCloseTo(4096, 4);
  });

  it('resolves culture, ward, landmark, and building at z16 in <1ms and returns null micro-details at z8', () => {
    const settlementsWithFeatures = [...world.settlements].sort((a, b) => b.population - a.population);
    const target = settlementsWithFeatures.find((s) => {
      const geom = cachedResolver(world, s);
      return geom.landmarks.length > 0 && geom.buildings.length > 0 && geom.wards.length > 0;
    })!;
    expect(target).toBeDefined();

    const geom = cachedResolver(world, target);
    const engine = new SpatialQueryEngine(world, cachedResolver);
    const radiusM = world.meta.planetRadiusMeters;

    // z8 must NOT return micro details even at city center
    const hitZ8 = engine.queryFeaturesAt(target.lon, target.lat, 8);
    expect(hitZ8.settlement?.id).toBe(target.id);
    expect(hitZ8.culture?.id).toBe(target.cultureId);
    expect(hitZ8.ward).toBeNull();
    expect(hitZ8.landmark).toBeNull();
    expect(hitZ8.building).toBeNull();

    // Find a landmark centroid guaranteed to fall inside one of its parts
    let lmX = 0;
    let lmY = 0;
    let lmExpectedId = '';
    for (const lm of geom.landmarks) {
      for (const part of lm.parts) {
        const [cx, cy] = centroidOfQuantizedRing(part.ring);
        if (pointInRing2D(cx, cy, part.ring) && !part.holes?.some((h) => pointInRing2D(cx, cy, h))) {
          lmX = cx;
          lmY = cy;
          lmExpectedId = lm.institutionId;
          break;
        }
      }
      if (lmExpectedId) break;
    }
    expect(lmExpectedId.length).toBeGreaterThan(0);

    const [lmLon, lmLat] = localMetersToLonLat(target.lon, target.lat, lmX, lmY, radiusM);
    const hitLm = engine.queryFeaturesAt(lmLon, lmLat, 16);
    expect(hitLm.settlement?.id).toBe(target.id);
    expect(hitLm.culture?.id).toBe(target.cultureId);
    expect(hitLm.landmark?.institutionId).toBe(lmExpectedId);

    // Find a building centroid strictly outside any landmark part
    let bX = 0;
    let bY = 0;
    let bExpectedId = -1;
    let bExpectedWard = '';
    for (const b of geom.buildings) {
      const [cx, cy] = centroidOfQuantizedRing(b.ring);
      if (!pointInRing2D(cx, cy, b.ring) || b.holes?.some((h) => pointInRing2D(cx, cy, h))) continue;
      const hitsAnyLandmark = geom.landmarks.some((lm) =>
        lm.parts.some(
          (p) => pointInRing2D(cx, cy, p.ring) && !p.holes?.some((h) => pointInRing2D(cx, cy, h)),
        ),
      );
      if (!hitsAnyLandmark) {
        bX = cx;
        bY = cy;
        bExpectedId = b.id;
        bExpectedWard = b.wardId;
        break;
      }
    }
    expect(bExpectedId).toBeGreaterThanOrEqual(0);

    const [bLon, bLat] = localMetersToLonLat(target.lon, target.lat, bX, bY, radiusM);
    // Warm once, then take median of 3 to avoid single-sample parallel-worker scheduler spikes
    let hitBldg = engine.queryFeaturesAt(bLon, bLat, 16);
    const samples: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      hitBldg = engine.queryFeaturesAt(bLon, bLat, 16);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const elapsedMs = samples[1]!;

    expect(elapsedMs).toBeLessThan(1);
    expect(hitBldg.settlement?.id).toBe(target.id);
    expect(hitBldg.culture?.id).toBe(target.cultureId);
    expect(hitBldg.building?.id).toBe(bExpectedId);
    expect(hitBldg.ward?.id).toBe(bExpectedWard);
  });

  it('clips macro land routes at roadHandOffRadiusM and smoothly deflects transit lines to city hubs at z>=10', () => {
    const target = [...world.settlements].sort((a, b) => b.population - a.population)[0]!;
    const geom = cachedResolver(world, target);
    expect(geom.transitHubs).toBeDefined();
    expect(geom.transitHubs!.roadHandOffRadiusM).toBeGreaterThan(80);

    const pipeline = new TilePipeline(world, undefined, cachedResolver);
    const coord = lonLatToTileXY(target.lon, target.lat, 14);
    const { payload } = pipeline.getTile(coord);

    for (const src of ['routes', 'rails', 'rail-services', 'airships', 'teleportation'] as const) {
      const verts = payload.lines[src]!.vertices;
      for (let i = 0; i < verts.length; i++) {
        expect(Number.isFinite(verts[i]!)).toBe(true);
      }
    }

    // Center-tile land route vertices (category <= 3) must NOT converge into the city's (0, 0) center
    const routeVerts = payload.lines['routes']!.vertices;
    const [originX, originY] = [
      ((target.lon + 180) / 360 * 2 ** coord.z - coord.x) * 4096,
      ((1 - Math.log(Math.tan((target.lat * Math.PI) / 180) + 1 / Math.cos((target.lat * Math.PI) / 180)) / Math.PI) * 0.5 * 2 ** coord.z - coord.y) * 4096,
    ];
    const cosLat = Math.max(1e-4, Math.cos((target.lat * Math.PI) / 180));
    const scale = (4096 * 2 ** coord.z) / (2 * Math.PI * world.meta.planetRadiusMeters * cosLat);
    const innerExclusionPx = geom.transitHubs!.roadHandOffRadiusM * 0.85 * scale;
    for (let i = 0; i + 9 < routeVerts.length; i += 10) {
      const cat = routeVerts[i + 7]!;
      if (cat > 3.5) continue; // maritime sea/river lanes dock at harbor
      const px = routeVerts[i]!;
      const py = routeVerts[i + 1]!;
      expect(Math.hypot(px - originX, py - originY)).toBeGreaterThanOrEqual(innerExclusionPx);
    }
  });
});
