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
import { generateWorld, recomputeWorldClimate, rescaleWorldState } from '@fantasy-maps/worldgen';
import {
  buildNaturalLandmarksGeoJsonSource,
  buildSdfGlyphAtlas,
  capitalMarkerBoxes,
  createSymbolCollisionTree,
  groupRingsIntoPolygons,
  layoutPointSymbolLayers,
  layoutTileSymbols,
  NATURAL_MARKER_CHARS,
  RANK_MARKER_CHARS,
  SpatialQueryEngine,
  TilePipeline,
} from '../src/index.js';
import { terrainFieldTile } from './helpers/wasm-tiles.js';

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

describe('country titles and capital stars', () => {
  // Guards against a country title printed across a capital's star, hiding it.
  it.each([3, 6, 10])('at zoom %i a country title anchored on a capital moves clear of its star', (zoom) => {
    const atlas = buildSdfGlyphAtlas('TIRILMARAGNE ');
    const title = { id: 10, type: 1 as const, tags: { name: 'TIRILMARAGNE', category: 5, priority: 100, minZoom: 0 }, geometry: [[2048, 2048]] as Array<[number, number]> };
    const capital = { id: 1, type: 1 as const, tags: { name: 'Tirilmar', category: 4, priority: 40, minZoom: 0 }, geometry: [[2060, 2052]] as Array<[number, number]> };
    const stars = capitalMarkerBoxes([capital], zoom);
    const symbols = layoutTileSymbols([title], atlas, zoom, undefined, stars);
    expect(quadCount(symbols)).toBe('TIRILMARAGNE'.length);
    // Each letter quad's box in tile units (offsets are px; 8 tile units per px at the tile's zoom).
    const [star] = stars.all();
    const ys = column(symbols, 3).map((oy) => 2048 + oy * 8);
    const overlapsStar = Math.min(...ys) < star!.maxY && Math.max(...ys) > star!.minY;
    expect(overlapsStar).toBe(false);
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

  // Guards against lookups cached for the old map being reused after the map is resized and
  // moved to another climate band, as the studio controls do in place.
  it('after the map is resized and given a new climate, no dry land is reported as ocean', () => {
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
    terrainFieldTile(world, lonLatToTileXY(world.settlements[0]!.lon, world.settlements[0]!.lat, 5));

    rescaleWorldState(world, 6600);
    recomputeWorldClimate(world, { climateBand: 'subtropical', temperatureOffsetC: 0 });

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

describe('natural landmark markers and layout', () => {
  it('packs distinct 28x28 analytical SDF marker glyphs for peaks (60), forests (61), and lakes (62)', () => {
    const atlas = buildSdfGlyphAtlas('Mount Greenwood Loch');
    const images = ([60, 61, 62] as const).map((cat) => {
      const g = atlas.glyphs[NATURAL_MARKER_CHARS[cat]]!;
      expect(g).toBeDefined();
      expect(g.width).toBe(28);
      expect(g.height).toBe(28);
      const x0 = Math.round(g.u0 * atlas.width);
      const y0 = Math.round(g.v0 * atlas.height);
      const pixels: number[] = [];
      for (let row = 0; row < g.height; row++) {
        const start = (y0 + row) * atlas.width + x0;
        for (let col = 0; col < g.width; col++) {
          pixels.push(atlas.alphaTexels[start + col]!);
        }
      }
      expect(Math.max(...pixels)).toBeGreaterThan(200);
      return pixels.join(',');
    });
    expect(new Set(images).size).toBe(3);

    // Forest SDF glyph (61) should maintain a distinct halo gap between center and side pines (not a fused blob)
    const forestGlyph = atlas.glyphs[NATURAL_MARKER_CHARS[61]]!;
    const fx0 = Math.round(forestGlyph.u0 * atlas.width);
    const fy0 = Math.round(forestGlyph.v0 * atlas.height);
    const midY = Math.floor(forestGlyph.height * 0.5);
    const midRow: number[] = [];
    for (let col = 0; col < forestGlyph.width; col++) {
      midRow.push(atlas.alphaTexels[(fy0 + midY) * atlas.width + fx0 + col]!);
    }
    const maxVal = Math.max(...midRow);
    const centerPeak = midRow[Math.floor(forestGlyph.width / 2)]!;
    expect(centerPeak).toBeGreaterThanOrEqual(210);
    // Flanking pines sit outside the gap valley (< 192 / 0.75 SDF fill threshold)
    expect(midRow.some((v) => v < 192 && v > 100)).toBe(true);
    expect(maxVal).toBeGreaterThanOrEqual(210);
  });

  it('builds GeoJSON features and lays out natural icon (70..72) + label (60..62) symbol quads', () => {
    const source = buildNaturalLandmarksGeoJsonSource([
      { id: 'peak:1', kind: 'peak', name: 'Mount Valen', lon: 2, lat: 42, elevationM: 3400 },
      { id: 'forest:2', kind: 'forest', name: 'Eldwood', lon: 5, lat: 44, areaKm2: 6100 },
      { id: 'lake:3', kind: 'lake', name: 'Meren Loch', lon: -3, lat: 40, areaKm2: 2100, cellCount: 10 },
    ]);
    expect(source.features).toHaveLength(3);
    expect(source.features.map((f) => f.properties?.category)).toEqual([60, 61, 62]);
    expect(source.features.map((f) => f.properties?.minZoom)).toEqual([3, 3, 3]);

    const atlas = buildSdfGlyphAtlas('Mount Valen Eldwood Meren Loch');
    const symbols = layoutTileSymbols(
      [
        { id: 1, type: 1, tags: { name: 'Mount Valen', category: 60, priority: 78, minZoom: 3 }, geometry: [[1000, 1200]] },
        { id: 2, type: 1, tags: { name: 'Eldwood', category: 61, priority: 72, minZoom: 3 }, geometry: [[2400, 2200]] },
        { id: 3, type: 1, tags: { name: 'Meren Loch', category: 62, priority: 74, minZoom: 3 }, geometry: [[3200, 3200]] },
      ],
      atlas,
      6,
    );
    const cats = new Set(column(symbols, 9));
    expect(cats.has(70)).toBe(true);
    expect(cats.has(60)).toBe(true);
    expect(cats.has(71)).toBe(true);
    expect(cats.has(61)).toBe(true);
    expect(cats.has(72)).toBe(true);
    expect(cats.has(62)).toBe(true);

    const sizes = column(symbols, 6);
    const categories = column(symbols, 9);
    const forestIconIdx = categories.indexOf(71);
    const forestTextIdx = categories.indexOf(61);
    expect(sizes[forestIconIdx]).toBeGreaterThanOrEqual(12);
    expect(sizes[forestIconIdx]).toBeLessThanOrEqual(14.5);
    expect(sizes[forestTextIdx]).toBeGreaterThanOrEqual(12.2);
  });

  it('culls overlapping lower-priority rural or natural icons when sharing a cross-layer collision tree', () => {
    const atlas = buildSdfGlyphAtlas('Pukhorsk Pereborod Farmstead Brewery Eldwood');

    // Case 1: City dot + label beats a co-located rural site
    const tree1 = createSymbolCollisionTree();
    const cityBuf = layoutTileSymbols(
      [{ id: 1, type: 1, tags: { name: 'Pukhorsk', category: 1, priority: 20 }, geometry: [[2000, 2000]] }],
      atlas,
      8,
      tree1,
    );
    const ruralBuf = layoutTileSymbols(
      [{ id: 2, type: 1, tags: { name: 'Pereborod Farmstead', category: 40, priority: 45 }, geometry: [[2000, 2000]] }],
      atlas,
      8,
      tree1,
    );
    expect(cityBuf.indices.length).toBeGreaterThan(0);
    expect(ruralBuf.indices.length).toBe(0);

    // Case 2: Natural landmark beats a co-located lower-priority rural site when sharing the same tree
    const tree2 = createSymbolCollisionTree();
    const naturalBuf = layoutTileSymbols(
      [{ id: 3, type: 1, tags: { name: 'Eldwood', category: 61, priority: 70 }, geometry: [[1800, 1800]] }],
      atlas,
      8,
      tree2,
    );
    const hiddenRuralBuf = layoutTileSymbols(
      [{ id: 4, type: 1, tags: { name: 'Brewery', category: 44, priority: 65 }, geometry: [[1800, 1800]] }],
      atlas,
      8,
      tree2,
    );
    expect(naturalBuf.indices.length).toBeGreaterThan(0);
    expect(hiddenRuralBuf.indices.length).toBe(0);
  });

  it('keeps volcano icons visible when a nearby settlement sits directly south and routes labels around icons', () => {
    const atlas = buildSdfGlyphAtlas('Toro Mount Belgoroslado ');
    const cityFeats = [
      {
        id: 1,
        type: 1 as const,
        tags: { name: 'Toro', category: 3, priority: 20.5, minZoom: 4 },
        geometry: [[2100, 2205]] as Array<[number, number]>,
      },
    ];
    const volcFeats = [
      {
        id: 2,
        type: 1 as const,
        tags: { name: 'Mount Belgoroslado', category: 31, priority: 114, minZoom: 0 },
        geometry: [[2000, 2000]] as Array<[number, number]>,
      },
    ];

    // At z6, Toro is ~205 tile units south of Mount Belgoroslado — previously Toro's north-placed
    // text label overlapped Mount Belgoroslado's iconBox and erased the volcano entirely.
    const buffers = layoutPointSymbolLayers(
      [
        { name: 'city-labels', features: cityFeats },
        { name: 'volcanoes', features: volcFeats },
      ],
      atlas,
      6,
    );
    const cityCats = new Set(column(buffers['city-labels']!, 9));
    const volcCats = new Set(column(buffers['volcanoes']!, 9));
    expect(cityCats.has(13)).toBe(true); // Toro icon
    expect(cityCats.has(3)).toBe(true); // Toro label (shifted below/beside)
    expect(volcCats.has(33)).toBe(true); // Mount Belgoroslado active volcano icon
    expect(volcCats.has(31)).toBe(true); // Mount Belgoroslado label

    // Verify Toro's text offsets shifted below its marker (positive offsetY) rather than covering the volcano north of it
    const cityVerts = buffers['city-labels']!.vertices;
    const textOffsetYs: number[] = [];
    for (let i = 0; i < cityVerts.length; i += 10) {
      if (cityVerts[i + 9] === 3) textOffsetYs.push(cityVerts[i + 3]!);
    }
    expect(textOffsetYs.length).toBeGreaterThan(0);
    expect(Math.min(...textOffsetYs)).toBeGreaterThan(0);
  });

  it('places volcano labels via 4-way fallback at z5 when settlements crowd the north side', () => {
    const atlas = buildSdfGlyphAtlas('Grodub Crater Pukhoronezh Zverod ');
    const cityFeats = [
      {
        id: 1,
        type: 1 as const,
        tags: { name: 'Pukhoronezh', category: 1, priority: 20.4, minZoom: 4 },
        geometry: [[1750, 1740]] as Array<[number, number]>,
      },
      {
        id: 2,
        type: 1 as const,
        tags: { name: 'Zverod', category: 1, priority: 20.3, minZoom: 4 },
        geometry: [[2220, 1730]] as Array<[number, number]>,
      },
    ];
    const volcFeats = [
      {
        id: 3,
        type: 1 as const,
        tags: { name: 'Grodub Crater', category: 30, priority: 61, minZoom: 0 },
        geometry: [[2000, 2000]] as Array<[number, number]>,
      },
    ];

    const buffers = layoutPointSymbolLayers(
      [
        { name: 'city-labels', features: cityFeats },
        { name: 'volcanoes', features: volcFeats },
      ],
      atlas,
      5,
    );
    const volcCats = new Set(column(buffers['volcanoes']!, 9));
    expect(volcCats.has(32)).toBe(true); // dormant volcano icon
    expect(volcCats.has(30)).toBe(true); // dormant volcano label placed cleanly below/beside at z5
  });

  it('preserves zoom monotonicity so an active volcano icon does not vanish when non-capital settlements activate at z4', () => {
    const atlas = buildSdfGlyphAtlas('Toro Mount Belgoroslado ');
    // Simulate zoom progression from z3..z7 where Toro starts 57 tile units away at z4 and doubles each zoom.
    for (const z of [3, 4, 5, 6, 7]) {
      const scale = 2 ** (z - 4);
      const cityFeats = [
        {
          id: 1,
          type: 1 as const,
          tags: { name: 'Toro', category: 3, priority: 20.5, minZoom: 4 },
          geometry: [[2000 + Math.round(26 * scale), 2000 + Math.round(51 * scale)]] as Array<[number, number]>,
        },
      ];
      const volcFeats = [
        {
          id: 2,
          type: 1 as const,
          tags: { name: 'Mount Belgoroslado', category: 31, priority: 114, minZoom: 0 },
          geometry: [[2000, 2000]] as Array<[number, number]>,
        },
      ];
      const buffers = layoutPointSymbolLayers(
        [
          { name: 'city-labels', features: cityFeats },
          { name: 'volcanoes', features: volcFeats },
        ],
        atlas,
        z,
      );
      const volcCats = new Set(column(buffers['volcanoes']!, 9));
      expect(volcCats.has(33), `volcano icon at z=${z}`).toBe(true);
      if (z >= 5) {
        expect(volcCats.has(31), `volcano label at z=${z}`).toBe(true);
      }
    }
  });

function tileHasIconAt(
  getTile: (z: number, x: number, y: number) => ReturnType<TilePipeline['getTile']>['payload'],
  layer: string,
  lon: number,
  lat: number,
  z: number,
  minCat: number,
  maxCat: number,
): boolean {
  const coord = lonLatToTileXY(lon, lat, z);
  const buf = getTile(coord.z, coord.x, coord.y).symbols[layer];
  if (!buf) return false;
  const n = 2 ** z;
  const tx = (((lon + 180) / 360) * n - coord.x) * 4096;
  const latRad = (lat * Math.PI) / 180;
  const ty = (((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n - coord.y) * 4096;
  const vb = buf.vertices;
  for (let i = 0; i < vb.length; i += 40) {
    const cat = vb[i + 9]!;
    if (cat >= minCat && cat <= maxCat && Math.hypot(vb[i]! - tx, vb[i + 1]! - ty) < 4) {
      return true;
    }
  }
  return false;
}

function assertLayerIconsMonotonic(
  getTile: (z: number, x: number, y: number) => ReturnType<TilePipeline['getTile']>['payload'],
  layer: string,
  items: ReadonlyArray<{ name: string; lon: number; lat: number }>,
  minCat: number,
  maxCat: number,
): void {
  const popOuts: string[] = [];
  for (const item of items) {
    let seen = false;
    const trace: string[] = [];
    for (let z = 0; z <= 8; z++) {
      const vis = tileHasIconAt(getTile, layer, item.lon, item.lat, z, minCat, maxCat);
      trace.push(vis ? String(z) : '.');
      if (vis) seen = true;
      else if (seen) {
        popOuts.push(`${item.name}: ${trace.join('')}`);
        break;
      }
    }
  }
  expect(popOuts, `${layer} icon pop-outs`).toEqual([]);
}

  it('guarantees strict icon zoom monotonicity across all point layers in TilePipeline (z0..z8)', () => {
    const world = generateWorld({
      worldSeed: 2026,
      template: 'continents',
      targetCellCount: 2500,
      polityCount: 6,
      settlementCount: 45,
      transportTech: { rail: false },
    });
    const fakeLandmarks = world.settlements.slice(0, 15).map((s, idx) => ({
      id: `forest:${idx}`,
      kind: 'forest' as const,
      name: `Test Forest ${idx}`,
      lon: s.lon + 0.08,
      lat: s.lat + 0.06,
      areaKm2: 7500,
    }));
    const pipe = new TilePipeline(world, undefined, undefined, {
      naturalLandmarksSource: buildNaturalLandmarksGeoJsonSource(fakeLandmarks),
    });

    const tileCache = new Map<string, ReturnType<TilePipeline['getTile']>['payload']>();
    const getTile = (z: number, x: number, y: number) => {
      const k = `${z}/${x}/${y}`;
      let t = tileCache.get(k);
      if (!t) {
        t = pipe.getTile({ z, x, y }).payload;
        tileCache.set(k, t);
      }
      return t;
    };

    assertLayerIconsMonotonic(getTile, 'volcanoes', world.volcanoes, 32, 33);
    assertLayerIconsMonotonic(getTile, 'city-labels', world.settlements, 11, 14);
    assertLayerIconsMonotonic(getTile, 'natural-landmarks', fakeLandmarks, 70, 72);
    assertLayerIconsMonotonic(
      getTile,
      'mines-quarries',
      (world.ruralSites ?? []).filter((s) => s.category === 'mining'),
      50,
      54,
    );
    assertLayerIconsMonotonic(
      getTile,
      'rural-sites',
      (world.ruralSites ?? []).filter((s) => s.category !== 'mining'),
      50,
      54,
    );
  });
});
