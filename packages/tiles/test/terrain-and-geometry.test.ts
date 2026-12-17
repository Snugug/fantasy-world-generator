// Expected values come from outside the code. If a test fails, fix the code or change the spec
// first. Do not edit a value to match the output.
// - docs/superpowers/specs/2026-11-13-webgl-viewport-and-macro-generator-design.md: terrain tile
//   border texels equal the neighbouring tile's edge texels (section 5 and the test list);
//   section 10.2: every non-capital settlement label appears at one shared zoom, capitals no
//   later, country labels are not cut off at a maximum zoom.
// - docs/superpowers/specs/2026-11-22-settlement-markers-design.md: marker category by rank.
// - Geometry: a surface through sample points passes through them; a ring inside a ring is a hole.
// - A comment starting "Guards against" names the wrong drawing the test exists to catch.
import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, lonLatToTileXY, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import { buildWorldGeoJsonSources, extrudeVtLines, groupRingsIntoPolygons, TilePipeline } from '../src/index.js';
import {
  drawnLineSegments,
  lineVertexAttr,
  polygonPieceCount,
  polygonTriangles,
  sampleTerrainAt,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
  TERRAIN_TILE_SKIRT,
  terrainFieldTile,
  tileBundle,
} from './helpers/wasm-tiles.js';

// Generating a world takes a second or more, so each world is built once and shared. No test in
// this file needs generated rail, so rail is off (the rail planner is the slowest stage). A test
// that needs to change a world works on a copy, never on the shared one.
const worlds = new Map<string, WorldState>();
function sharedWorld(template: 'continents' | 'mediterranean' = 'continents'): WorldState {
  let world = worlds.get(template);
  if (!world) {
    world = generateWorld({
      worldSeed: 55,
      targetCellCount: 1600,
      template,
      polityCount: 4,
      settlementCount: 20,
      transportTech: { rail: false },
    });
    worlds.set(template, world);
  }
  return world;
}

const lineCoords = (f: GeoJSON.Feature) => (f.geometry as GeoJSON.LineString).coordinates;
/** One tile over the whole world: every map feature, uncut by tile edges. */
const WHOLE_WORLD = { z: 0, x: 0, y: 0 };

describe('terrain surface', () => {
  it('the border elevations of a terrain tile equal the edge elevations of the tile beside it', () => {
    const world = sharedWorld();
    const leftTile = lonLatToTileXY(4, 46, 5);
    const rightTile = { z: 5, x: leftTile.x + 1, y: leftTile.y };
    const left = terrainFieldTile(world, leftTile);
    const right = terrainFieldTile(world, rightTile);

    // Columns 0..SKIRT-1 and INNER+SKIRT..SIZE-1 are the 2-texel skirt; columns SKIRT..INNER+SKIRT-1 are the tile itself.
    const elevationColumn = (buf: Float32Array, col: number) =>
      Array.from(
        { length: TERRAIN_TILE_INNER },
        (_, i) => buf[((i + TERRAIN_TILE_SKIRT) * TERRAIN_TILE_SIZE + col) * 4]!,
      );
    const closeTo = (values: number[]) => values.map((v) => expect.closeTo(v, 4));

    expect(elevationColumn(right, 0)).toEqual(closeTo(elevationColumn(left, TERRAIN_TILE_INNER)));
    expect(elevationColumn(right, 1)).toEqual(closeTo(elevationColumn(left, TERRAIN_TILE_INNER + 1)));
    expect(elevationColumn(left, TERRAIN_TILE_INNER + TERRAIN_TILE_SKIRT)).toEqual(
      closeTo(elevationColumn(right, TERRAIN_TILE_SKIRT)),
    );
    expect(elevationColumn(left, TERRAIN_TILE_INNER + TERRAIN_TILE_SKIRT + 1)).toEqual(
      closeTo(elevationColumn(right, TERRAIN_TILE_SKIRT + 1)),
    );
  });

  // Guards against a small flat pimple at every cell centre on the hillshade.
  it('on a steady east-west slope the ground keeps rising straight through a cell centre', () => {
    const world = sharedWorld();
    const { mesh, cells } = world;

    const volcanoCells = new Set((world.volcanoes ?? []).map((v) => v.cellId));
    let testedCells = 0;
    for (let c = 0; c < mesh.cellCount && testedCells < 20; c++) {
      if (volcanoCells.has(c)) continue;
      const h0 = cells.elevationMeters[c]!;
      if (h0 < 80 || cells.waterbodyId[c] !== -1 || mesh.cellBoundaryFlags[c] === 1) continue;

      const lon = mesh.cellLon[c]!;
      const lat = mesh.cellLat[c]!;
      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;

      let minWestElev = Infinity;
      let maxWestElev = -Infinity;
      let minEastElev = Infinity;
      let maxEastElev = -Infinity;
      let hasAllLandNeighbors = true;

      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! < 0) {
          hasAllLandNeighbors = false;
          break;
        }
        const dx = mesh.cellLon[nb]! - lon;
        const dy = mesh.cellLat[nb]! - lat;
        if (Math.abs(dx) <= Math.abs(dy) * 0.7) continue;
        const hNb = cells.elevationMeters[nb]!;
        if (dx < 0) {
          if (hNb < minWestElev) minWestElev = hNb;
          if (hNb > maxWestElev) maxWestElev = hNb;
        } else {
          if (hNb < minEastElev) minEastElev = hNb;
          if (hNb > maxEastElev) maxEastElev = hNb;
        }
      }

      if (!hasAllLandNeighbors) continue;
      const risingEast = maxWestElev < h0 - 50 && minEastElev > h0 + 50 && minEastElev - maxWestElev > 150;
      const risingWest = minWestElev > h0 + 50 && maxEastElev < h0 - 50 && minWestElev - maxEastElev > 150;
      if (!risingEast && !risingWest) continue;

      const [hLeft] = sampleTerrainAt(world, lon - 0.002, lat);
      const [hCenter] = sampleTerrainAt(world, lon, lat);
      const [hRight] = sampleTerrainAt(world, lon + 0.002, lat);

      expect((hCenter - hLeft) * (hRight - hCenter)).toBeGreaterThan(0);
      expect(Math.min(Math.abs(hCenter - hLeft), Math.abs(hRight - hCenter))).toBeGreaterThan(0.02);
      testedCells++;
    }

    expect(testedCells).toBeGreaterThan(0);
  });

  // Guards against a straight cliff along the rectangle of the map bounds.
  it.each([
    ['west', (b: WorldState['meta']['bounds']) => [b.minLon + 0.005, (b.minLat + b.maxLat) / 2, b.minLon - 0.005, (b.minLat + b.maxLat) / 2]],
    ['east', (b: WorldState['meta']['bounds']) => [b.maxLon - 0.005, (b.minLat + b.maxLat) / 2, b.maxLon + 0.005, (b.minLat + b.maxLat) / 2]],
    ['south', (b: WorldState['meta']['bounds']) => [(b.minLon + b.maxLon) / 2, b.minLat + 0.005, (b.minLon + b.maxLon) / 2, b.minLat - 0.005]],
    ['north', (b: WorldState['meta']['bounds']) => [(b.minLon + b.maxLon) / 2, b.maxLat - 0.005, (b.minLon + b.maxLon) / 2, b.maxLat + 0.005]],
  ] as const)('the ground does not jump across the %s edge of the map', (_edge, points) => {
    const world = sharedWorld();
    const [lonIn, latIn, lonOut, latOut] = points(world.meta.bounds);
    const [inside] = sampleTerrainAt(world, lonIn!, latIn!);
    const [outside] = sampleTerrainAt(world, lonOut!, latOut!);
    expect(Math.abs(inside - outside)).toBeLessThan(80);
  });

  it('halfway between a land cell and a deep-sea neighbour the ground is not below sea level', () => {
    const world = sharedWorld();
    const { mesh, cells } = world;
    const midpointElevations: number[] = [];
    for (let c = 0; c < mesh.cellCount && midpointElevations.length < 25; c++) {
      if (cells.elevationMeters[c]! < 15) continue;
      for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! < -50) {
          const lon = (mesh.cellLon[c]! + mesh.cellLon[nb]!) * 0.5;
          const lat = (mesh.cellLat[c]! + mesh.cellLat[nb]!) * 0.5;
          midpointElevations.push(sampleTerrainAt(world, lon, lat)[0]);
          break;
        }
      }
    }
    expect(midpointElevations.length).toBeGreaterThan(0);
    expect(Math.min(...midpointElevations)).toBeGreaterThanOrEqual(0);
  });

  // Guards against a nearest-cell search that is cut short, so a centre reads a neighbour's value.
  it("at every cell centre the sampled elevation, rainfall and temperature are that cell's own", () => {
    const world = sharedWorld();
    const { bounds } = world.meta;
    const { mesh, cells } = world;
    const wrong: number[] = [];
    let checked = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      const lon = mesh.cellLon[c]!;
      const lat = mesh.cellLat[c]!;
      if (lon < bounds.minLon || lon > bounds.maxLon || lat < bounds.minLat || lat > bounds.maxLat) continue;
      checked++;
      const [elev, precip, temp, landMask] = sampleTerrainAt(world, lon, lat);
      const elevation = cells.elevationMeters[c]!;
      const matches =
        Math.abs(elev - elevation) < 5e-5 &&
        Math.abs(precip - cells.precipMm[c]!) < 5e-5 &&
        Math.abs(temp - cells.tempMeanC[c]!) < 5e-5 &&
        landMask === (elevation >= 0 ? 1 : 0);
      if (!matches) wrong.push(c);
    }
    expect(checked).toBeGreaterThan(1000);
    expect(wrong).toEqual([]);
  });
});

describe('nested rings', () => {
  it('a sea inside a continent is a hole in it, and an island in that sea is a polygon of its own with its pond as a hole', () => {
    const continent: Array<[number, number]> = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
    const inlandSea: Array<[number, number]> = [[4, 4], [16, 4], [16, 16], [4, 16], [4, 4]];
    const seaIsland: Array<[number, number]> = [[8, 8], [12, 8], [12, 12], [8, 12], [8, 8]];
    const islandPond: Array<[number, number]> = [[9, 9], [11, 9], [11, 11], [9, 11], [9, 9]];

    const grouped = groupRingsIntoPolygons([islandPond, seaIsland, continent, inlandSea]);
    const firstCorners = grouped.map((polygon) => polygon.map((ring) => ring[0])).sort((a, b) => a[0]![0] - b[0]![0]);
    expect(firstCorners).toEqual([
      [[0, 0], [4, 4]],
      [[8, 8], [9, 9]],
    ]);
  });
});

describe('rivers', () => {
  it('a river cut in two by a tile edge keeps one steady widening from source to mouth', () => {
    const riverPiece = (clipStart: number, clipEnd: number, geometry: Array<[number, number]>) =>
      extrudeVtLines([
        {
          id: 11,
          type: 2,
          tags: { category: 1, scalarA: 80, scalarB: 0.8, isTaperedRiver: 1, mapbox_clip_start: clipStart, mapbox_clip_end: clipEnd },
          geometry: [geometry],
        },
      ]).vertices;
    // Each point gives two vertices of ten numbers; the ninth number is the width at that point.
    const widthAt = (vertices: Float32Array, point: number) => vertices[point * 2 * 10 + 8]!;
    const upstream = riverPiece(0.0, 0.5, [[100, 100], [500, 300], [900, 500]]);
    const downstream = riverPiece(0.5, 1.0, [[0, 500], [400, 700], [800, 900]]);

    // Source width 0.8, mouth width 80: a quarter of the way is 20.6, half way is 40.4.
    expect(widthAt(upstream, 0)).toBeCloseTo(0.8, 4);
    expect(widthAt(upstream, 1)).toBeCloseTo(20.6, 4);
    expect(widthAt(upstream, 2)).toBeCloseTo(40.4, 4);
    expect(widthAt(downstream, 0)).toBeCloseTo(40.4, 4);
    expect(widthAt(downstream, 2)).toBeCloseTo(80, 4);
  });

  it('the pieces a river is drawn in join end to end, each starting at the width the last one ended at', () => {
    const world = sharedWorld();
    // One tile over the whole world, so no river is cut by a tile edge. A river is drawn in
    // separate pieces where it passes into or out of its own water area (category changes).
    const lines = tileBundle(world, WHOLE_WORLD).riverLines;
    const attr = (v: number, k: number) => lineVertexAttr(lines, v, k);
    const spans = new Map<number, Array<[number, number]>>(); // river line -> distance ranges drawn
    const widthsAt = new Map<string, number[]>(); // river line + distance along it -> widths drawn there
    const categories = new Map<number, Set<number>>();
    for (let t = 0; t + 2 < lines.indices.length; t += 3) {
      const tri = [lines.indices[t]!, lines.indices[t + 1]!, lines.indices[t + 2]!];
      const id = attr(tri[0]!, 6);
      const ds = tri.map((v) => attr(v, 4));
      spans.set(id, [...(spans.get(id) ?? []), [Math.min(...ds), Math.max(...ds)]]);
      categories.set(id, (categories.get(id) ?? new Set()).add(attr(tri[0]!, 7)));
      for (const v of tri) {
        const key = `${id}@${Math.round(attr(v, 4) * 1e4)}`;
        widthsAt.set(key, [...(widthsAt.get(key) ?? []), attr(v, 8)]);
      }
    }
    const gaps: string[] = [];
    for (const [id, ranges] of spans) {
      ranges.sort((p, q) => p[0] - q[0]);
      let reach = ranges[0]![1];
      for (const [from, to] of ranges) {
        if (from > reach + 1e-3) gaps.push(`river line ${id} at distance ${reach}`);
        reach = Math.max(reach, to);
      }
    }
    const widthSteps = [...widthsAt].filter(([, ws]) => Math.max(...ws) - Math.min(...ws) > 1e-5 * Math.max(1, ...ws));
    expect([...categories.values()].some((c) => c.size > 1)).toBe(true); // some river is drawn in several pieces
    expect(gaps).toEqual([]);
    expect(widthSteps.map(([key]) => key)).toEqual([]);
  });

  it('main-stem river discharge never decreases downstream and reaches carry positive physical widths', () => {
    const world = sharedWorld();
    for (const r of world.rivers) {
      for (let i = 1; i < r.dischargeAtVertex.length; i++) {
        expect(r.dischargeAtVertex[i]!).toBeGreaterThanOrEqual(r.dischargeAtVertex[i - 1]! - 1e-4);
      }
    }
    const lines = tileBundle(world, WHOLE_WORLD).riverLines;
    const vertexCount = lines.vertices.length / 10;
    const invalidWidths: number[] = [];
    for (let v = 0; v < vertexCount; v++) if (!(lineVertexAttr(lines, v, 8) > 0)) invalidWidths.push(v);
    expect(vertexCount).toBeGreaterThan(0);
    expect(invalidWidths).toEqual([]);
  });
});

describe('coastlines, countries and labels', () => {
  // Guards against the cut along the map edge being drawn as a coast.
  it('where land runs off the edge of the map, no coastline is drawn along that edge', () => {
    const world = sharedWorld('mediterranean');
    const bundle = tileBundle(world, WHOLE_WORLD);
    const { minLon, minLat, maxLon, maxLat } = world.meta.bounds;
    const epsLon = (maxLon - minLon) * 1e-4;
    const epsLat = (maxLat - minLat) * 1e-4;
    const alongOneEdge = (p0: number[], p1: number[]): boolean =>
      (Math.abs(p0[0]! - minLon) <= epsLon && Math.abs(p1[0]! - minLon) <= epsLon) ||
      (Math.abs(p0[0]! - maxLon) <= epsLon && Math.abs(p1[0]! - maxLon) <= epsLon) ||
      (Math.abs(p0[1]! - minLat) <= epsLat && Math.abs(p1[1]! - minLat) <= epsLat) ||
      (Math.abs(p0[1]! - maxLat) <= epsLat && Math.abs(p1[1]! - maxLat) <= epsLat);

    const landTriangles = polygonTriangles(bundle.staticVectors.polygons.landmass, WHOLE_WORLD);
    const landOnEdge = landTriangles.some(([a, b, c]) => alongOneEdge(a, b) || alongOneEdge(b, c) || alongOneEdge(c, a));
    expect(landOnEdge).toBe(true); // this world does have land on the map edge
    const coastSegments = drawnLineSegments(bundle.staticVectors.lines.coastlines, WHOLE_WORLD);
    expect(coastSegments.length).toBeGreaterThan(0);
    expect(coastSegments.filter((seg) => alongOneEdge(seg.a, seg.b))).toEqual([]);
  });

  it('countries and biomes are drawn as merged areas, far fewer than one shape per cell', () => {
    const world = sharedWorld('mediterranean');
    const { polygons } = tileBundle(world, WHOLE_WORLD).staticVectors;
    let landCells = 0;
    let claimedCells = 0;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (world.cells.elevationMeters[c]! >= 0 && world.cells.waterbodyId[c] === -1) {
        landCells++;
        if (world.cells.polityId[c]! > 0) claimedCells++;
      }
    }
    const biomeShapes = polygonPieceCount(polygons.biomes);
    const countryShapes = polygonPieceCount(polygons.polities);
    expect(biomeShapes).toBeGreaterThan(0);
    expect(countryShapes).toBeGreaterThan(0);
    expect(biomeShapes).toBeLessThan(landCells * 0.25);
    expect(countryShapes).toBeLessThan(claimedCells * 0.1);
  });


  // Guards against a border drawn only when the neighbour has the lower cell number, which
  // leaves an unclaimed cell fenced on some sides only.
  it('a cell no country claims has a frontier drawn against every neighbouring country cell, whichever has the lower number', () => {
    const shared = sharedWorld();
    // The test un-claims one cell, so it works on a copy of the country ids.
    const world: WorldState = { ...shared, cells: { ...shared.cells, polityId: shared.cells.polityId.slice() } };
    const { mesh, cells } = world;

    // Ensure at least one unclaimed interior dry-land cell has polity neighbors with both nb < c and nb > c
    let unclaimedTarget = -1;
    for (let target = Math.floor(mesh.cellCount * 0.25); target < mesh.cellCount; target++) {
      if (cells.elevationMeters[target]! < 0 || cells.waterbodyId[target] !== -1 || cells.polityId[target]! === 0) {
        continue;
      }
      const ns = mesh.cellNeighborOffsets[target]!;
      const ne = mesh.cellNeighborOffsets[target + 1]!;
      let hasLowerPolityNeighbor = false;
      let hasHigherPolityNeighbor = false;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! >= 0 && cells.waterbodyId[nb] === -1 && cells.polityId[nb]! > 0) {
          if (nb < target) hasLowerPolityNeighbor = true;
          if (nb > target) hasHigherPolityNeighbor = true;
        }
      }
      if (hasLowerPolityNeighbor && hasHigherPolityNeighbor) {
        cells.polityId[target] = 0;
        unclaimedTarget = target;
        break;
      }
    }
    expect(unclaimedTarget).toBeGreaterThanOrEqual(0);

    const borders = tileBundle(world, WHOLE_WORLD).staticVectors.lines.borders;
    // scalarA 1 marks a frontier (a country against unclaimed land); 2 a border between countries.
    const frontierSegments = drawnLineSegments(borders, WHOLE_WORLD).filter((seg) => lineVertexAttr(borders, seg.vertex, 8) === 1);

    // Each edge shared with a country cell must have a frontier point near its middle.
    const frontierPts: Array<[number, number]> = frontierSegments.flatMap((seg) => [seg.a, seg.b]);

    const ns = mesh.cellNeighborOffsets[unclaimedTarget]!;
    const ne = mesh.cellNeighborOffsets[unclaimedTarget + 1]!;
    let checkedLower = 0;
    let checkedHigher = 0;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (cells.elevationMeters[nb]! < 0 || cells.polityId[nb]! === 0) continue;
      const midLon = (mesh.cellLon[unclaimedTarget]! + mesh.cellLon[nb]!) * 0.5;
      const midLat = (mesh.cellLat[unclaimedTarget]! + mesh.cellLat[nb]!) * 0.5;
      const cellDist = Math.hypot(
        mesh.cellLon[unclaimedTarget]! - mesh.cellLon[nb]!,
        mesh.cellLat[unclaimedTarget]! - mesh.cellLat[nb]!,
      );
      let minDist = Infinity;
      for (const [fx, fy] of frontierPts) {
        const d = Math.hypot(fx - midLon, fy - midLat);
        if (d < minDist) minDist = d;
      }
      expect(minDist).toBeLessThan(cellDist * 0.45);
      if (nb < unclaimedTarget) checkedLower++;
      else checkedHigher++;
    }
    expect(checkedLower).toBeGreaterThan(0);
    expect(checkedHigher).toBeGreaterThan(0);
  });

  it('every settlement has a label', () => {
    const world = sharedWorld();
    expect(buildWorldGeoJsonSources(world)['city-labels'].features.length).toBe(world.settlements.length);
  });

  it('every non-capital settlement label appears at one shared zoom, and capitals no later', () => {
    const labels = buildWorldGeoJsonSources(sharedWorld())['city-labels'].features;
    const capitalZooms = labels.filter((f) => f.properties?.tier === 'capital').map((f) => Number(f.properties?.minZoom));
    const otherZooms = new Set(labels.filter((f) => f.properties?.tier !== 'capital').map((f) => Number(f.properties?.minZoom)));
    expect(capitalZooms.length).toBeGreaterThan(0);
    expect(otherZooms.size).toBe(1);
    expect(Math.max(...capitalZooms)).toBeLessThanOrEqual([...otherZooms][0]!);
  });

  it('rank and population do not decide which non-capital label wins a collision or when it appears', () => {
    const world = sharedWorld();
    const base = world.settlements.find((s) => s.administrativeTier !== 'capital')!;
    const variants: WorldState = {
      ...world,
      settlements: [
        { ...base, id: 777, administrativeTier: 'provincial', population: 25_000 },
        { ...base, id: 777, administrativeTier: 'municipal', population: 4_000 },
        { ...base, id: 777, administrativeTier: 'none', population: 350 },
      ],
    };
    const labels = buildWorldGeoJsonSources(variants)['city-labels'].features;
    expect(new Set(labels.map((f) => f.properties?.priority)).size).toBe(1);
    expect(new Set(labels.map((f) => f.properties?.minZoom)).size).toBe(1);
  });

  it.each([
    ['capital', 4],
    ['provincial', 3],
    ['municipal', 2],
    ['none', 1],
  ] as const)('a settlement of rank %s gets marker category %i', (administrativeTier, category) => {
    const world = sharedWorld();
    const one: WorldState = { ...world, settlements: [{ ...world.settlements[0]!, administrativeTier }] };
    expect(buildWorldGeoJsonSources(one)['city-labels'].features[0]?.properties?.category).toBe(category);
  });

  it('country labels are shown from the widest zoom and are never cut off at a maximum zoom', () => {
    const labels = buildWorldGeoJsonSources(sharedWorld())['country-labels'].features;
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.map((f) => [f.properties?.minZoom, f.properties?.maxZoom])).toEqual(labels.map(() => [0, undefined]));
  });
});

describe('rail, airship and teleportation lines', () => {
  const link = (world: WorldState, id: number, medium: 'rail' | 'airship' | 'teleportation') => {
    const a = world.settlements[0]!;
    const b = world.settlements[1]!;
    return {
      id,
      medium,
      surface: null,
      cellPath: new Uint32Array([a.cellId, b.cellId]),
      coordinates: new Float32Array([a.lon, a.lat, (a.lon + b.lon) * 0.5, (a.lat + b.lat) * 0.5, b.lon, b.lat]),
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 12, administrative: 4, pilgrimage: 1, military: 2 },
      pinned: false,
    };
  };
  const withLinks = (): WorldState => {
    const world = sharedWorld();
    return {
      ...world,
      routes: [...world.routes, link(world, 9001, 'rail'), link(world, 9002, 'airship'), link(world, 9003, 'teleportation')],
    };
  };

  it('each is drawn from its own source, and none of them is added to the roads source', () => {
    const before = buildWorldGeoJsonSources(sharedWorld());
    const after = buildWorldGeoJsonSources(withLinks());
    expect(after.routes.features.length).toBe(before.routes.features.length);
    expect(after.rails.features.some((f) => f.id === 9001)).toBe(true);
    expect(after.airships.features.some((f) => f.id === 9002)).toBe(true);
    expect(after.teleportation.features.some((f) => f.id === 9003)).toBe(true);
  });

  it('a map tile over the link carries line geometry for all three', () => {
    const world = withLinks();
    const tile = lonLatToTileXY(world.settlements[0]!.lon, world.settlements[0]!.lat, 5);
    const { lines } = new TilePipeline(world).getTile(tile).payload;
    expect(lines.rails!.vertices.length).toBeGreaterThan(0);
    expect(lines.airships!.vertices.length).toBeGreaterThan(0);
    expect(lines.teleportation!.vertices.length).toBeGreaterThan(0);
  });

  it('each end of a teleportation link is ringed by a closed loop that is a true circle on the map', () => {
    const world = withLinks();
    const rings = buildWorldGeoJsonSources(world)
      .teleportation.features.map(lineCoords)
      .filter((c) => c.length > 3 && Math.hypot(c[0]![0]! - c.at(-1)![0]!, c[0]![1]! - c.at(-1)![1]!) < 1e-8);
    const roundnessAround = (lon: number, lat: number) => {
      const [cx, cy] = lonLatToMercatorNormalized(lon, lat);
      return rings.map((ring) => {
        const radii = ring.map((p) => {
          const [px, py] = lonLatToMercatorNormalized(p[0]!, p[1]!);
          return Math.hypot(px - cx, py - cy);
        });
        return Math.max(...radii) / Math.min(...radii);
      });
    };
    // For each end, some ring is centred on it: all its points are the same distance away.
    for (const end of [world.settlements[0]!, world.settlements[1]!]) {
      expect(Math.min(...roundnessAround(end.lon, end.lat))).toBeLessThan(1.005);
    }
  });

  // Owner ruling: train services may share track. The shared track itself is drawn once, so its
  // sleepers are not drawn twice out of step.
  it('a stretch of track used by two rail routes is drawn once', () => {
    const world = sharedWorld();
    const twoRoutesOneTrack: WorldState = { ...world, routes: [link(world, 9001, 'rail'), link(world, 9004, 'rail')] };
    const quantised = (p: number[]) => `${Math.round(p[0]! * 1e5)}:${Math.round(p[1]! * 1e5)}`;
    const segments = buildWorldGeoJsonSources(twoRoutesOneTrack).rails.features.flatMap((f) => {
      const line = lineCoords(f);
      return line.slice(1).map((p, i) => [quantised(line[i]!), quantised(p)].sort().join('|'));
    });
    expect(segments.length).toBe(2);
    expect(new Set(segments).size).toBe(2);
  });
});

describe('rail tunnels', () => {
  // A straight 7-point rail route far from everything else on the map.
  const point = (k: number) => [Math.fround(170 + k * 0.5), Math.fround(-60 + k * 0.25)];
  const railFeatures = (tunnelSpans?: ReadonlyArray<readonly [number, number]>) => {
    const route = {
      id: 9100,
      medium: 'rail' as const,
      surface: null,
      cellPath: new Uint32Array([0, 1]),
      coordinates: new Float32Array([0, 1, 2, 3, 4, 5, 6].flatMap((k) => [170 + k * 0.5, -60 + k * 0.25])),
      fromSettlementId: 0,
      toSettlementId: 1,
      traffic: { trade: 3, administrative: 2, pilgrimage: 0, military: 0 },
      pinned: false,
      ...(tunnelSpans ? { tunnelSpans } : {}),
    };
    const world = sharedWorld();
    return buildWorldGeoJsonSources({ ...world, routes: [...world.routes, route] }).rails.features.filter((f) => f.id === 9100);
  };
  const flags = (f: GeoJSON.Feature) => [f.properties?.tunnel ?? 0, f.properties?.portalStart ?? 0, f.properties?.portalEnd ?? 0];

  it.each([
    ['no tunnel list', undefined],
    ['an empty tunnel list', []],
  ])('a route with %s is drawn as one open line through all its points', (_label, spans) => {
    const features = railFeatures(spans);
    expect(features.map(flags)).toEqual([[0, 0, 0]]);
    expect(features.map(lineCoords)).toEqual([[0, 1, 2, 3, 4, 5, 6].map(point)]);
  });

  it('only the stretch inside a tunnel span is drawn as tunnel, with a portal at each end', () => {
    const features = railFeatures([[2, 4]]);
    expect(features.map(flags)).toEqual([
      [0, 0, 0],
      [1, 1, 1],
      [0, 0, 0],
    ]);
    expect(features.map(lineCoords)).toEqual([[0, 1, 2].map(point), [2, 3, 4].map(point), [4, 5, 6].map(point)]);
  });

  it('a route may start in a tunnel, end in one, and have several', () => {
    const features = railFeatures([[0, 1], [3, 4], [5, 6]]);
    expect(features.map((f) => [f.properties?.tunnel ?? 0, lineCoords(f)])).toEqual([
      [1, [0, 1].map(point)],
      [0, [1, 2, 3].map(point)],
      [1, [3, 4].map(point)],
      [0, [4, 5].map(point)],
      [1, [5, 6].map(point)],
    ]);
  });

  describe('what the line shader is given for each vertex', () => {
    // Each vertex is ten numbers. The last is the tunnel code: 0 for open rail, else
    // 1 + (1 if the piece starts at a portal) + (2 if it ends at one). The one before it is,
    // for a tunnel, the distance left to the end of the piece.
    const tunnelTags = { category: 5, scalarA: 5, scalarB: 1, tunnel: 1, portalStart: 1, portalEnd: 1 };
    const vertices = extrudeVtLines([
      { type: 2, id: 7, tags: { ...tunnelTags, mapbox_clip_start: 0, mapbox_clip_end: 1 }, geometry: [[[0, 0], [100, 0], [300, 0]]] },
      // This piece was cut by the tile edge at its start, so that end is not a portal.
      { type: 2, id: 8, tags: { ...tunnelTags, mapbox_clip_start: 0.4, mapbox_clip_end: 1 }, geometry: [[[0, 10], [50, 10]]] },
      { type: 2, id: 9, tags: { category: 5, scalarA: 5, scalarB: 0, mapbox_clip_start: 0, mapbox_clip_end: 1 }, geometry: [[[0, 20], [50, 20]]] },
    ]).vertices;
    const field = (vertex: number, index: number) => vertices[vertex * 10 + index];

    it('a whole tunnel with a portal at both ends has code 4 on every vertex', () => {
      expect([0, 1, 2, 3, 4, 5].map((i) => field(i, 9))).toEqual([4, 4, 4, 4, 4, 4]);
    });

    it('each tunnel vertex carries the distance left to the end of its piece', () => {
      expect([0, 1, 2, 3, 4, 5].map((i) => field(i, 8))).toEqual([300, 300, 200, 200, 0, 0]);
    });

    it('a tunnel end cut off by the tile edge is not marked as a portal: code 3, not 4', () => {
      expect(field(6, 9)).toBe(3);
    });

    it('open rail has code 0 and keeps its own line weight', () => {
      expect([10, 11].map((i) => field(i, 9))).toEqual([0, 0]);
      expect([10, 11].map((i) => field(i, 8))).toEqual([5, 5]);
    });
  });
});
