// Expected values come from outside the code. If a test fails, fix the code or change the spec
// first. Do not edit a value to match the output.
// - docs/superpowers/specs/2026-11-22-settlement-markers-design.md: one marker shape per rank
//   (capital: solid star, regional seat: dot in a circle, local seat: solid dot, other: hollow
//   circle), sizes growing with rank.
// - docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md, section 10.2:
//   country titles at every zoom, capitals from the widest zoom, every other settlement from one
//   shared zoom; section 5: pointing at the map reports what is drawn there.
// - A comment starting "Guards against" names the wrong behaviour the test exists to catch.
// The time budget for pointing at the map is tested once, in city-tile.test.ts.
import { describe, expect, it } from 'vitest';
import { lonLatToTileXY, type WorldState } from '@fantasy-maps/core';
import { generateWorld, recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '@fantasy-maps/generator';
import {
  buildSdfGlyphAtlas,
  buildTerrainFieldTile,
  groupRingsIntoPolygons,
  layoutTileSymbols,
  RANK_MARKER_CHARS,
  SpatialQueryEngine,
  TilePipeline,
} from '../src/index.js';

// Symbol vertices are ten numbers each: [anchorX, anchorY, offsetX, offsetY, u, v, size, halo,
// priority, category]. A quad is four vertices and six indices.
const quadCount = (symbols: { indices: Uint32Array }) => symbols.indices.length / 6;
const column = (symbols: { vertices: Float32Array }, index: number) =>
  Array.from({ length: symbols.vertices.length / 10 }, (_, v) => symbols.vertices[v * 10 + index]!);

describe('settlement markers', () => {
  const atlas = buildSdfGlyphAtlas('ABC ');
  const markerTexels = (rank: 1 | 2 | 3 | 4): Uint8Array => {
    const glyph = atlas.glyphs[RANK_MARKER_CHARS[rank]]!;
    const x0 = Math.round(glyph.u0 * atlas.width);
    const y0 = Math.round(glyph.v0 * atlas.height);
    const out = new Uint8Array(glyph.width * glyph.height);
    for (let row = 0; row < glyph.height; row++) {
      const start = (y0 + row) * atlas.width + x0;
      out.set(atlas.alphaTexels.subarray(start, start + glyph.width), row * glyph.width);
    }
    return out;
  };
  // In these distance-field images a texel above 191 is inside the shape.
  const centreIsInk = (rank: 1 | 2 | 3 | 4) => {
    const glyph = atlas.glyphs[RANK_MARKER_CHARS[rank]]!;
    return markerTexels(rank)[Math.floor(glyph.height / 2) * glyph.width + Math.floor(glyph.width / 2)]! > 191;
  };

  it('each of the four ranks has its own marker image', () => {
    const images = ([1, 2, 3, 4] as const).map((rank) => markerTexels(rank).join(','));
    expect(new Set(images).size).toBe(4);
  });

  it.each([
    [1, 'a hollow circle', false],
    [2, 'a solid dot', true],
    [3, 'a dot in a circle', true],
    [4, 'a solid star', true],
  ] as const)('the rank %i marker is %s, so its centre is ink: %s', (rank, _shape, ink) => {
    expect(centreIsInk(rank)).toBe(ink);
  });

  it('a higher rank gets a larger marker and a larger name', () => {
    const labelAtlas = buildSdfGlyphAtlas('Town ');
    const sizes = ([1, 2, 3, 4] as const).map((category) => {
      const symbols = layoutTileSymbols(
        [{ id: 1, type: 1, tags: { name: 'Town', category }, geometry: [[2048, 2048]] }],
        labelAtlas,
        7,
      );
      // The marker quad comes first, the letters after it.
      const size = column(symbols, 6);
      return { marker: size[0]!, name: size.at(-1)! };
    });
    const ascending = (values: number[]) => values.every((v, i) => i === 0 || v > values[i - 1]!);
    expect(ascending(sizes.map((s) => s.marker))).toBe(true);
    expect(ascending(sizes.map((s) => s.name))).toBe(true);
  });
});

describe('label layout in a tile', () => {
  it('of two labels at the same spot only the more important one is drawn', () => {
    const atlas = buildSdfGlyphAtlas('Waterdeep ');
    const symbols = layoutTileSymbols(
      [
        { id: 1, type: 1, tags: { name: 'Waterdeep', category: 1 }, geometry: [[2048, 2048]] },
        { id: 2, type: 1, tags: { name: 'Waterdeep', category: 4 }, geometry: [[2048, 2048]] },
      ],
      atlas,
    );
    // One marker and nine letters, all with the capital's priority.
    expect(quadCount(symbols)).toBe(1 + 'Waterdeep'.length);
    expect(new Set(column(symbols, 8))).toEqual(new Set([4]));
  });

  describe('which labels a zoom level shows', () => {
    const atlas = buildSdfGlyphAtlas('VALENORCapProvTownVil ');
    const point = (x: number, y: number): Array<[number, number]> => [[x, y]];
    // Tags as the world sources write them: country title and capital from zoom 0, others from 4.
    const features = [
      { id: 10, type: 1 as const, tags: { name: 'VALENOR', category: 5, priority: 100, minZoom: 0 }, geometry: point(500, 500) },
      { id: 1, type: 1 as const, tags: { name: 'Cap', category: 4, priority: 40, minZoom: 0 }, geometry: point(1500, 1500) },
      { id: 2, type: 1 as const, tags: { name: 'Prov', category: 3, priority: 20.5, minZoom: 4 }, geometry: point(2500, 1500) },
      { id: 3, type: 1 as const, tags: { name: 'Town', category: 2, priority: 20.3, minZoom: 4 }, geometry: point(1500, 2500) },
      { id: 4, type: 1 as const, tags: { name: 'Vil', category: 1, priority: 20.1, minZoom: 4 }, geometry: point(3500, 3500) },
    ];
    // A country title is letters only; a settlement is one marker plus its letters.
    const titleAndCapital = 'VALENOR'.length + (1 + 'Cap'.length);
    const everything = titleAndCapital + (1 + 'Prov'.length) + (1 + 'Town'.length) + (1 + 'Vil'.length);

    it('below the shared settlement zoom only the country title and the capital are drawn', () => {
      expect(quadCount(layoutTileSymbols(features, atlas, 3))).toBe(titleAndCapital);
    });

    it.each([4, 8, 12])('at zoom %i the country title and every settlement of every rank are drawn', (zoom) => {
      expect(quadCount(layoutTileSymbols(features, atlas, zoom))).toBe(everything);
    });
  });
});

// Generating a world takes a second or more, so this one is built once and shared. Nothing here
// needs generated rail, so rail is off (the rail planner is the slowest stage). A far-north
// inland-sea world gives long coasts at high latitude, where land and sea are easiest to confuse.
let coastal: WorldState | undefined;
const coastalWorld = (): WorldState =>
  (coastal ??= generateWorld({
    worldSeed: 404,
    template: 'mediterranean',
    climateBand: 'subarctic',
    mapWidthKm: 3200,
    targetCellCount: 2600,
    polityCount: 5,
    settlementCount: 30,
    transportTech: { rail: false },
  }));

describe('pointing at the map', () => {
  it('pointing at a settlement finds that settlement', () => {
    const world = coastalWorld();
    const city = world.settlements[0]!;
    expect(new SpatialQueryEngine(world).queryFeaturesAt(city.lon, city.lat, 10).settlement?.id).toBe(city.id);
  });

  it('pointing at the first point of a river finds that river', () => {
    const world = coastalWorld();
    const river = world.rivers[0]!;
    const hit = new SpatialQueryEngine(world).queryFeaturesAt(river.coordinates[0]!, river.coordinates[1]!, 10);
    expect(hit.river).not.toBeNull();
  });

  it('pointing at the first point of a road or sea lane finds a route', () => {
    const world = coastalWorld();
    const route = world.routes[0]!;
    const hit = new SpatialQueryEngine(world).queryFeaturesAt(route.coordinates[0]!, route.coordinates[1]!, 10);
    expect(hit.route).not.toBeNull();
  });

  // Guards against looking a route up by the cells it passes through: an airship line is drawn
  // as a curve that leaves those cells.
  it('a route is found along the line it is drawn on, even where that line leaves its cells', () => {
    const shared = coastalWorld();
    const a = shared.settlements[0]!;
    const b = shared.settlements[1]!;
    const midLon = (a.lon + b.lon) * 0.5 + 0.25;
    const midLat = (a.lat + b.lat) * 0.5 + 0.25;
    const world: WorldState = {
      ...shared,
      routes: [
        ...shared.routes,
        {
          id: 9999,
          medium: 'airship',
          surface: null,
          cellPath: new Uint32Array([a.cellId, b.cellId]),
          coordinates: new Float32Array([a.lon, a.lat, midLon, midLat, b.lon, b.lat]),
          fromSettlementId: a.id,
          toSettlementId: b.id,
          traffic: { trade: 10, administrative: 2, pilgrimage: 0, military: 0 },
          pinned: false,
        },
      ],
    };
    expect(new SpatialQueryEngine(world).queryFeaturesAt(midLon, midLat, 10).route?.id).toBe(9999);
  });

  it('just inland of every coast, pointing reports land, as the drawn land polygons show', () => {
    const pointInRing = (px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i]!;
        const [xj, yj] = ring[j]!;
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    // Inside a polygon means inside its outer ring and outside every hole.
    const inPolygons = (px: number, py: number, polygons: ReadonlyArray<ReadonlyArray<ReadonlyArray<[number, number]>>>) =>
      polygons.some((rings) => pointInRing(px, py, rings[0]!) && !rings.slice(1).some((hole) => pointInRing(px, py, hole)));

    const world = coastalWorld();
    const { bounds } = world.meta;
    const spatial = new SpatialQueryEngine(world);
    const land = groupRingsIntoPolygons(world.landmassPolygons);
    const lakes = world.waterbodies.filter((w) => w.kind !== 'ocean').flatMap((w) => groupRingsIntoPolygons(w.polygonRings));

    let probes = 0;
    const reportedAsSea: Array<[number, number]> = [];
    for (const polygon of land) {
      const outer = polygon[0]!;
      for (let i = 0; i < outer.length - 1; i += 3) {
        const a = outer[i]!;
        const b = outer[i + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-6) continue;
        // Step a little off the middle of this coast segment, to its landward side.
        const step = Math.min(0.012, len * 0.25);
        const lon = (a[0] + b[0]) * 0.5 - (dy / len) * step;
        const lat = (a[1] + b[1]) * 0.5 + (dx / len) * step;
        const onMap =
          lon > bounds.minLon + 1e-4 && lon < bounds.maxLon - 1e-4 && lat > bounds.minLat + 1e-4 && lat < bounds.maxLat - 1e-4;
        if (!onMap || !inPolygons(lon, lat, land) || inPolygons(lon, lat, lakes)) continue;
        probes++;
        const hit = spatial.queryFeaturesAt(lon, lat, 9);
        if (hit.biome === 'ocean' || hit.elevationMeters < 0) reportedAsSea.push([lon, lat]);
      }
    }
    expect(probes).toBeGreaterThan(25);
    expect(reportedAsSea).toEqual([]);
  });

  it('pointing outside the map reports ocean, never the land at the nearest map edge', () => {
    const world = coastalWorld();
    const { bounds } = world.meta;
    const hit = new SpatialQueryEngine(world).queryFeaturesAt(bounds.minLon - 2.0, (bounds.minLat + bounds.maxLat) * 0.5, 6);
    expect(hit.biome).toBe('ocean');
  });

  // Guards against lookups cached for the old map being reused after the map is resized,
  // moved to another climate band and turned, as the studio controls do in place.
  it('after the map is resized, given a new climate and turned, no dry land is reported as ocean', () => {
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
      transportTech: { rail: false },
    });
    // Fill the caches for the map as first generated.
    new SpatialQueryEngine(world).queryFeaturesAt(world.settlements[0]!.lon, world.settlements[0]!.lat, 6);
    buildTerrainFieldTile(world, lonLatToTileXY(world.settlements[0]!.lon, world.settlements[0]!.lat, 5));

    rescaleWorldState(world, 6600);
    recomputeWorldClimate(world, { climateBand: 'subtropical', temperatureOffsetC: 0 });
    rotateWorldState(world, 1);
    rotateWorldState(world, 1);

    const spatial = new SpatialQueryEngine(world);
    const { mesh, cells } = world;
    const places: Array<[string, number, number]> = world.settlements.map((s) => [`settlement ${s.id}`, s.lon, s.lat]);
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1) places.push([`cell ${c}`, mesh.cellLon[c]!, mesh.cellLat[c]!]);
    }
    const reportedAsSea = places
      .filter(([, lon, lat]) => {
        const hit = spatial.queryFeaturesAt(lon, lat, 9);
        return hit.biome === 'ocean' || hit.elevationMeters < 0;
      })
      .map(([name]) => name);
    expect(reportedAsSea).toEqual([]);
  });
});

describe('tile payload sent from the worker', () => {
  // postMessage throws if its transfer list names the same buffer twice.
  it('lists each buffer to transfer once', () => {
    const world = coastalWorld();
    const city = world.settlements[0]!;
    const { transferables } = new TilePipeline(world).getTile(lonLatToTileXY(city.lon, city.lat, 6));
    expect(transferables.length).toBeGreaterThan(0);
    expect(new Set(transferables).size).toBe(transferables.length);
  });
});
