import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import {
  generateWorld,
  recomputeWorldClimate,
  rescaleWorldState,
  rotateWorldState,
} from '@fantasy-maps/generator';
import {
  buildSdfGlyphAtlas,
  buildTerrainFieldTile,
  groupRingsIntoPolygons,
  layoutTileSymbols,
  RANK_MARKER_CHARS,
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

    const marks = [1, 2, 3, 4].map((k) => atlas.glyphs[RANK_MARKER_CHARS[k as 1 | 2 | 3 | 4]]!);
    for (const g of marks) expect(g.width).toBe(28);
    const texels = marks.map((g) => {
      const x0 = Math.round(g.u0 * atlas.width);
      const y0 = Math.round(g.v0 * atlas.height);
      const out = new Uint8Array(28 * 28);
      for (let row = 0; row < 28; row++) {
        const start = (y0 + row) * atlas.width + x0;
        out.set(atlas.alphaTexels.subarray(start, start + 28), row * 28);
      }
      return out;
    });
    expect(new Set(texels.map((t) => t.join(','))).size).toBe(4);
    const centre = (t: Uint8Array) => t[14 * 28 + 14]!;
    expect(centre(texels[0]!)).toBeLessThan(191); // hollow ring
    expect(centre(texels[1]!)).toBeGreaterThan(191); // solid dot
    expect(centre(texels[2]!)).toBeGreaterThan(191); // dot in ring
    expect(centre(texels[3]!)).toBeGreaterThan(191); // solid star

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
    // Verify surviving quads carry the higher-priority (4), icon category (14), and text category (4)
    expect(symbols.vertices[8]).toBe(4);
    expect(symbols.vertices[9]).toBe(14);
    expect(symbols.vertices[49]).toBe(4);
  });

  it('falls back to the town marker when a feature category is non-numeric', () => {
    const atlas = buildSdfGlyphAtlas('Ab ');
    const symbols = layoutTileSymbols(
      [{ id: 1, type: 1, tags: { name: 'Ab', category: 'bogus' }, geometry: [[2048, 2048]] }],
      atlas,
    );
    expect(symbols.indices.length / 6).toBe(1 + 'Ab'.length);
  });

  it('reveals Realm titles across all zooms, Capitals at z0+, and all non-capital burgs uniformly at z4+', () => {
    const atlas = buildSdfGlyphAtlas('VALENORCapProvTownVil ');
    const features = [
      { id: 10, type: 1 as const, tags: { name: 'VALENOR', category: 5, priority: 100, minZoom: 0 }, geometry: [[500, 500]] as Array<[number, number]> },
      { id: 1, type: 1 as const, tags: { name: 'Cap', category: 4, priority: 40, minZoom: 0 }, geometry: [[1500, 1500]] as Array<[number, number]> },
      { id: 2, type: 1 as const, tags: { name: 'Prov', category: 3, priority: 20.5, minZoom: 4 }, geometry: [[2500, 1500]] as Array<[number, number]> },
      { id: 3, type: 1 as const, tags: { name: 'Town', category: 2, priority: 20.3, minZoom: 4 }, geometry: [[1500, 2500]] as Array<[number, number]> },
      { id: 4, type: 1 as const, tags: { name: 'Vil', category: 1, priority: 20.1, minZoom: 4 }, geometry: [[3500, 3500]] as Array<[number, number]> },
    ];

    // At z3: Realm title (7 chars) + Capital (1 icon + 3 chars) render; ALL non-capital burgs stay hidden
    const z3 = layoutTileSymbols(features, atlas, 3);
    expect(z3.indices.length / 6).toBe('VALENOR'.length + (1 + 'Cap'.length));

    // At z4: ALL non-capital burgs (provincial, municipal, none) appear together with both icon AND text label
    const expectedAllZ4Quads =
      'VALENOR'.length +
      (1 + 'Cap'.length) +
      (1 + 'Prov'.length) +
      (1 + 'Town'.length) +
      (1 + 'Vil'.length);
    const z4 = layoutTileSymbols(features, atlas, 4);
    expect(z4.indices.length / 6).toBe(expectedAllZ4Quads);

    // At z8 & z12: Realm title remains visible alongside all settlements when maxZoom is omitted
    const z8 = layoutTileSymbols(features, atlas, 8);
    expect(z8.indices.length / 6).toBe(expectedAllZ4Quads);
    const z12 = layoutTileSymbols(features, atlas, 12);
    expect(z12.indices.length / 6).toBe(expectedAllZ4Quads);

    // Omitting minZoom tags falls back to uniform defaults (0 for realm & capital, 4 for all non-capital burgs)
    const featuresWithoutMinZoom = features.map((f) => {
      const { minZoom: _minZoom, ...restTags } = f.tags;
      return { ...f, tags: restTags };
    });
    expect(layoutTileSymbols(featuresWithoutMinZoom, atlas, 3).indices.length / 6).toBe(
      'VALENOR'.length + (1 + 'Cap'.length),
    );
    expect(layoutTileSymbols(featuresWithoutMinZoom, atlas, 4).indices.length / 6).toBe(expectedAllZ4Quads);

    // Explicit maxZoom tag on a feature is still respected
    const featuresWithRealmMaxZoom = [
      { ...features[0]!, tags: { ...features[0]!.tags, maxZoom: 7.5 } },
      ...features.slice(1),
    ];
    expect(layoutTileSymbols(featuresWithRealmMaxZoom, atlas, 8).indices.length / 6).toBe(
      expectedAllZ4Quads - 'VALENOR'.length,
    );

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
      { id: 2, type: 1 as const, tags: { name: 'VALENOR', category: 3, priority: 20.5 }, geometry: [[2450, 2000]] as Array<[number, number]> },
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
      'city-buildings',
      'city-ground',
      'city-water',
      'lakes',
      'landmass',
      'map-ocean',
      'polities',
    ]);
    expect(Object.keys(payload.lines).sort()).toEqual([
      'airships',
      'borders',
      'cells',
      'city-details',
      'city-streets',
      'city-walls',
      'coastlines',
      'map-frame',
      'rail-services',
      'rails',
      'rivers',
      'routes',
      'teleportation',
    ]);
    expect(Object.keys(payload.symbols).sort()).toEqual([
      'city-labels',
      'city-micro-labels',
      'country-labels',
    ]);
    const z8Coord = lonLatToTileXY(targetCity.lon, targetCity.lat, 8);
    const { payload: z8Payload } = pipeline.getTile(z8Coord);
    expect(Object.keys(z8Payload.symbols).sort()).toEqual([
      'city-labels',
      'city-micro-labels',
      'country-labels',
    ]);
    expect(z8Payload.symbols['city-labels']!.vertices.length).toBeGreaterThan(0);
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

  it('never misreports dry landmasses as ocean after in-place rescale, climate shift, and rotation', () => {
    const world = generateWorld({
      worldSeed: 908626,
      template: 'old-world',
      formatId: '16:9',
      orientation: 'landscape',
      mapWidthKm: 1600,
      climateBand: 'temperate',
      targetCellCount: 2500,
      polityCount: 6,
      settlementCount: 40,
    });

    // Warm up WeakMap caches before in-place transforms (simulates live worker session)
    const initialSpatial = new SpatialQueryEngine(world);
    initialSpatial.queryFeaturesAt(world.settlements[0]!.lon, world.settlements[0]!.lat, 6);
    const initTile = lonLatToTileXY(world.settlements[0]!.lon, world.settlements[0]!.lat, 5);
    buildTerrainFieldTile(world, initTile);

    // Mutate WorldState in-place just like Map Width + Latitude Band + Rotate in the Studio UI
    rescaleWorldState(world, 6600);
    recomputeWorldClimate(world, { climateBand: 'subtropical', temperatureOffsetC: 0 });
    rotateWorldState(world, 1);
    rotateWorldState(world, 1);

    const postSpatial = new SpatialQueryEngine(world);
    for (const s of world.settlements) {
      const hit = postSpatial.queryFeaturesAt(s.lon, s.lat, 8);
      expect(hit.biome).not.toBe('ocean');
      expect(hit.elevationMeters).toBeGreaterThanOrEqual(0);
    }

    // Check every dry-land cell center across the entire rescaled/shifted/rotated continent
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (world.cells.elevationMeters[c]! >= 0 && world.cells.waterbodyId[c] === -1) {
        const hit = postSpatial.queryFeaturesAt(world.mesh.cellLon[c]!, world.mesh.cellLat[c]!, 9);
        expect(hit.biome).not.toBe('ocean');
        expect(hit.elevationMeters).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('aligns coastal & high-latitude queryFeaturesAt strictly with rendered landmass and lake polygons', () => {
    const pointInRing = (px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const xi = ring[i]![0];
        const yi = ring[i]![1];
        const xj = ring[j]![0];
        const yj = ring[j]![1];
        const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (intersect) inside = !inside;
      }
      return inside;
    };
    const inGroupedPolys = (
      px: number,
      py: number,
      polys: ReadonlyArray<ReadonlyArray<ReadonlyArray<[number, number]>>>,
    ): boolean => {
      for (const rings of polys) {
        if (rings.length === 0 || !pointInRing(px, py, rings[0]!)) continue;
        let inHole = false;
        for (let h = 1; h < rings.length; h++) {
          if (pointInRing(px, py, rings[h]!)) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return true;
      }
      return false;
    };

    const world = generateWorld({
      worldSeed: 404,
      template: 'mediterranean',
      climateBand: 'subarctic',
      mapWidthKm: 3200,
      targetCellCount: 2600,
      polityCount: 5,
      settlementCount: 30,
    });
    const spatial = new SpatialQueryEngine(world);
    const landPolys = groupRingsIntoPolygons(world.landmassPolygons);
    const lakePolys = world.waterbodies
      .filter((w) => w.kind !== 'ocean')
      .flatMap((w) => groupRingsIntoPolygons(w.polygonRings));

    // Probe points slightly inward along coastal landmass rings (where zoomed coastal hover happens)
    let coastalLandSamples = 0;
    for (const poly of landPolys) {
      const outer = poly[0]!;
      for (let i = 0; i < outer.length - 1; i += 3) {
        const a = outer[i]!;
        const b = outer[i + 1]!;
        const mx = (a[0] + b[0]) * 0.5;
        const my = (a[1] + b[1]) * 0.5;
        // Normal pointing inward for CCW outer ring: (-dy, dx)
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) continue;
        const eps = Math.min(0.012, len * 0.25);
        const tx = mx - (dy / len) * eps;
        const ty = my + (dx / len) * eps;
        if (
          tx <= world.meta.bounds.minLon + 1e-4 ||
          tx >= world.meta.bounds.maxLon - 1e-4 ||
          ty <= world.meta.bounds.minLat + 1e-4 ||
          ty >= world.meta.bounds.maxLat - 1e-4
        ) {
          continue;
        }
        if (inGroupedPolys(tx, ty, landPolys) && !inGroupedPolys(tx, ty, lakePolys)) {
          coastalLandSamples++;
          const hit = spatial.queryFeaturesAt(tx, ty, 9);
          expect(hit.biome).not.toBe('ocean');
          expect(hit.elevationMeters).toBeGreaterThanOrEqual(0);
        }
      }
    }
    expect(coastalLandSamples).toBeGreaterThan(25);

    // Out-of-bounds queries outside map frame must report ocean, never clamp onto border land
    const outHit = spatial.queryFeaturesAt(
      world.meta.bounds.minLon - 2.0,
      (world.meta.bounds.minLat + world.meta.bounds.maxLat) * 0.5,
      6,
    );
    expect(outHit.biome).toBe('ocean');
  });
});
