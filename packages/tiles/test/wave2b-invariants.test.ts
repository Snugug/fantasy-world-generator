import { describe, expect, it } from 'vitest';
import {
  computeGroundField,
  lonLatToMercatorNormalized,
  lonLatToTileXY,
  type CityPeriUrbanBelt,
  type RealizedSettlementGeometry,
  type River,
  type Route,
  type Waterfall,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import {
  buildSdfGlyphAtlas,
  buildWorldGeoJsonSources,
  compileCityTileLayers,
  extrudeVtLines,
  layoutTileSymbols,
  NATURAL_MARKER_CHARS,
  buildSettlementBBoxIndex,
  buildRuralSiteBBoxIndex,
} from '../src/index.js';
import { sampleContinuousSurfaceElevation } from '../src/spatial-index/sample-surface-elevation.js';
import { buildWaterfallFeatures } from '../src/world-geojson/emit-waterfalls.js';
import { buildVoronoiTopology } from '../src/world-geojson/build-voronoi-topology.js';
import { extractSmoothedRegionGraph } from '../src/world-geojson/extract-smoothed-region-graph.js';
import {
  drawnLineSegments,
  lineVertexAttr,
  nearestDrawnSegmentMeters,
  POLYGON_VERTEX_FLOATS,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
  TERRAIN_TILE_SKIRT,
  terrainFieldTile,
  tileBundle,
} from './helpers/wasm-tiles.js';

function evalMouthBlendAtX(
  verts: Float32Array,
  indices: Uint32Array,
  targetX: number,
  targetY: number,
): number | null {
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i]! * 6;
    const b = indices[i + 1]! * 6;
    const c = indices[i + 2]! * 6;
    const x0 = verts[a]!;
    const y0 = verts[a + 1]!;
    const b0 = verts[a + 4]!;
    const x1 = verts[b]!;
    const y1 = verts[b + 1]!;
    const b1 = verts[b + 4]!;
    const x2 = verts[c]!;
    const y2 = verts[c + 1]!;
    const b2 = verts[c + 4]!;

    const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(det) < 1e-10) continue;
    const l0 = ((y1 - y2) * (targetX - x2) + (x2 - x1) * (targetY - y2)) / det;
    const l1 = ((y2 - y0) * (targetX - x2) + (x0 - x2) * (targetY - y2)) / det;
    const l2 = 1 - l0 - l1;
    if (l0 >= -1e-4 && l1 >= -1e-4 && l2 >= -1e-4) {
      return l0 * b0 + l1 * b1 + l2 * b2;
    }
  }
  return null;
}

/** A river ribbon along latitude 20°N straddling longitude 0, its mouth blend rising downstream. */
function seamRiver(): River {
  const lons = [-0.18, -0.09, 0.0, 0.09, 0.18];
  const blends = [0.0, 0.25, 0.52, 0.78, 1.0];
  const hw = 0.03;
  const outerRing: number[] = [];
  const outerMouthBlend: number[] = [];
  for (let i = 0; i < lons.length; i++) {
    outerRing.push(lons[i]!, 20 + hw);
    outerMouthBlend.push(blends[i]!);
  }
  for (let i = lons.length - 1; i >= 0; i--) {
    outerRing.push(lons[i]!, 20 - hw);
    outerMouthBlend.push(blends[i]!);
  }
  return {
    id: 88,
    name: 'Seam Test River',
    coordinates: new Float32Array([-0.18, 20, -0.09, 20, 0.0, 20, 0.09, 20, 0.18, 20]),
    dischargeAtVertex: new Float32Array([100, 110, 120, 130, 140]),
    widthMetersAtVertex: new Float32Array([120, 130, 140, 150, 160]),
    mouthBlendAtVertex: new Float32Array(blends),
    mouthWaterbodyId: 0,
    waterPolygons: [
      {
        outerRing: Float32Array.from(outerRing),
        outerMouthBlend: Float32Array.from(outerMouthBlend),
        mouthTarget: 0,
        islands: [],
        islandKinds: [],
      },
    ],
    pinned: false,
  };
}

/** `world` with a square saltwater lake, a paved road with a bridge and a ferry span, and a rail bridge. */
function saltLakeAndSpansWorld(world: WorldState): WorldState {
  return {
    ...world,
    waterbodies: [
      ...world.waterbodies,
      {
        id: 999,
        kind: 'saltwater-lake',
        name: 'Alkali Basin',
        surfaceElevationMeters: 120,
        polygonRings: [
          [
            [1.0, 1.0],
            [1.2, 1.0],
            [1.2, 1.2],
            [1.0, 1.2],
            [1.0, 1.0],
          ],
        ],
      },
    ],
    routes: [
      {
        id: 7001,
        medium: 'land',
        surface: 'paved-road',
        cellPath: new Uint32Array([0, 1, 2, 3, 4]),
        coordinates: new Float32Array([2.0, 2.0, 2.02, 2.0, 2.04, 2.0, 2.06, 2.0, 2.08, 2.0]),
        bridgeSpans: [[1, 2]],
        ferrySpans: [[3, 4]],
        fromSettlementId: 1,
        toSettlementId: 2,
        traffic: { trade: 50, administrative: 20, pilgrimage: 5, military: 5 },
        pinned: false,
      } satisfies Route,
      {
        id: 7002,
        medium: 'rail',
        surface: null,
        cellPath: new Uint32Array([0, 1, 2, 3]),
        coordinates: new Float32Array([3.0, 2.0, 3.02, 2.0, 3.04, 2.0, 3.06, 2.0]),
        bridgeSpans: [[1, 2]],
        fromSettlementId: 1,
        toSettlementId: 2,
        traffic: { trade: 40, administrative: 10, pilgrimage: 0, military: 0 },
        pinned: false,
      } satisfies Route,
    ],
  };
}

/** `world` whose first settlement is a small town with an open-field peri-urban belt and one haul track. */
function periUrbanTownWorld(world: WorldState): WorldState {
  const s0 = world.settlements[0]!;
  const periUrban: CityPeriUrbanBelt = {
    regime: 'open-field-strips',
    boundsMeters: [-500, -500, 500, 500],
    groundAreas: [],
    waterLines: [],
    enclosures: [],
    buildings: [],
    streets: [
      {
        id: 42,
        tier: 'alley',
        widthMeters: 4,
        minZoom: 9,
        coords: new Int16Array([0, 0, 800, 0]),
      },
    ],
  };
  const fakeGeom: RealizedSettlementGeometry = {
    version: 1,
    style: 'medieval-european',
    styleIndex: 1,
    scaleBand: 'town',
    boundsMeters: [-200, -200, 200, 200],
    wards: [],
    groundAreas: [],
    waterAreas: [],
    waterLines: [],
    streets: [],
    walls: [],
    fortNodes: [],
    buildings: [],
    landmarks: [],
    labels: [],
    periUrban,
  };
  return {
    ...world,
    settlements: [{ ...s0, realizedGeometry: fakeGeom }],
  };
}

describe('Wave 2B tile, shader-data & geometry invariants', () => {
  const world2026 = generateWorld({
    worldSeed: 2026,
    template: 'continents',
    targetCellCount: 4000,
    polityCount: 5,
    settlementCount: 16,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('the z14 terrain tile matches the ground elevation the map reports where it is pointed at (|diff| < 1e-4 m)', () => {
    const worldNoWf: WorldState = { ...world2026, waterfalls: [] };
    const { mesh, cells } = worldNoWf;
    // Pick a coastal land cell so the coastal-shelf path is actively exercised.
    let targetCell = -1;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
      for (let i = mesh.cellNeighborOffsets[c]!; i < mesh.cellNeighborOffsets[c + 1]!; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! < 0) {
          targetCell = c;
          break;
        }
      }
      if (targetCell >= 0) break;
    }
    expect(targetCell).toBeGreaterThanOrEqual(0);

    // Offset slightly from cell center so we land inside the cell & trigger the z14 convexity fast path.
    const lon = mesh.cellLon[targetCell]! + 0.004;
    const lat = mesh.cellLat[targetCell]! + 0.004;
    const coord = lonLatToTileXY(lon, lat, 14);
    const tile = terrainFieldTile(worldNoWf, coord);

    // Sample interior texel (row=128, col=128) -> u = (128 - (SKIRT - 0.5)) / INNER
    const scale = 2 ** coord.z;
    const u = (128 - (TERRAIN_TILE_SKIRT - 0.5)) / TERRAIN_TILE_INNER;
    const sampleLon = ((coord.x + u) / scale) * 360 - 180;
    const ny = (coord.y + u) / scale;
    const sampleLat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * ny))) * 180) / Math.PI;
    // Find nearest cell to sample point
    let nearest = targetCell;
    let bestD = Infinity;
    for (let c = 0; c < mesh.cellCount; c++) {
      const d = (mesh.cellLon[c]! - sampleLon) ** 2 + (mesh.cellLat[c]! - sampleLat) ** 2;
      if (d < bestD) {
        bestD = d;
        nearest = c;
      }
    }
    const expectedElev = sampleContinuousSurfaceElevation(worldNoWf, nearest, sampleLon, sampleLat);
    const tileElev = tile[(128 * TERRAIN_TILE_SIZE + 128) * 4]!;
    expect(Math.abs(tileElev - expectedElev)).toBeLessThan(1e-4);
  });

  it('injects monotonic sub-cell waterfall escarpment relief into z14 terrain field tiles with zero dipole bump', () => {
    const ground = computeGroundField(world2026);
    // Pick a steep upland land cell and align the waterfall bearing strictly downhill along (-gradLon, -gradLat).
    let bestCell = -1;
    let bestGrad = 0;
    for (let c = 0; c < world2026.mesh.cellCount; c++) {
      if (world2026.cells.elevationMeters[c]! < 250 || world2026.cells.waterbodyId[c] !== -1) continue;
      const g = Math.hypot(ground.gradLon[c]!, ground.gradLat[c]!);
      if (g > bestGrad) {
        bestGrad = g;
        bestCell = c;
      }
    }
    expect(bestCell).toBeGreaterThanOrEqual(0);
    const wfLon = world2026.mesh.cellLon[bestCell]!;
    const wfLat = world2026.mesh.cellLat[bestCell]!;
    const cosLat = Math.max(0.15, Math.cos((wfLat * Math.PI) / 180));
    const bearingRad = Math.atan2(-ground.gradLat[bestCell]!, -ground.gradLon[bestCell]! / cosLat);
    const wf: Waterfall = {
      id: 901,
      name: 'Escarpment Falls',
      riverId: 1,
      vertexIndex: 2,
      lon: wfLon,
      lat: wfLat,
      bearingRad,
      dropMeters: 90,
      discharge: 80,
      widthMeters: 30,
      kind: 'plunge',
      blocksNavigation: true,
    };
    const worldWithWf: WorldState = { ...world2026, waterfalls: [wf] };
    const worldWithoutWf: WorldState = { ...world2026, waterfalls: [] };
    const coord = lonLatToTileXY(wfLon, wfLat, 14);
    const tWith = terrainFieldTile(worldWithWf, coord);
    const tBase = terrainFieldTile(worldWithoutWf, coord);

    let maxPosDiff = -Infinity;
    let maxNegDiff = Infinity;
    for (let i = 0; i < tWith.length; i += 4) {
      const diff = tWith[i]! - tBase[i]!;
      if (diff > maxPosDiff) maxPosDiff = diff;
      if (diff < maxNegDiff) maxNegDiff = diff;
    }
    // Pure-incision downstream gorge carve: ZERO positive dipole mound, strong downward cliff incision.
    expect(maxPosDiff).toBeLessThanOrEqual(0.01);
    expect(maxNegDiff).toBeLessThan(-5);
  });

function makeStraightBrookWaterfallFixture(planetR: number): {
  river: River;
  wf: Waterfall;
  mPerDegLat: number;
  mPerDegLon: number;
} {
  const mPerDegLat = (planetR * Math.PI) / 180;
  const lat0 = 40;
  const mPerDegLon = mPerDegLat * Math.cos((lat0 * Math.PI) / 180);
  // Straight eastward river with narrow 7 m width (testing zero 12 m / 1.04x inflation).
  const river: River = {
    id: 55,
    name: 'Silver Brook',
    coordinates: new Float32Array([
      10.0 - 400 / mPerDegLon, lat0,
      10.0 - 200 / mPerDegLon, lat0,
      10.0 + 200 / mPerDegLon, lat0,
      10.0 + 600 / mPerDegLon, lat0,
      10.0 + 1000 / mPerDegLon, lat0,
    ]),
    dischargeAtVertex: new Float32Array([4, 4, 4, 4, 4]),
    widthMetersAtVertex: new Float32Array([7, 7, 7, 7, 7]),
    mouthWaterbodyId: 0,
    pinned: false,
  };
  // Place crest halfway between vertex 1 and 2 (at lon = 10.0, 200 m upstream of vertex 2!).
  const wf: Waterfall = {
    id: 12,
    name: 'Silver Falls',
    riverId: 55,
    vertexIndex: 2,
    lon: 10.0,
    lat: lat0,
    bearingRad: 0,
    dropMeters: 32,
    discharge: 4,
    widthMeters: 7,
    kind: 'cascade',
    blocksNavigation: true,
  };
  return { river, wf, mPerDegLat, mPerDegLon };
}

function samplePolylineAtArcFraction(
  coords: ReadonlyArray<[number, number]>,
  targetFrac: number,
  mPerDegLon: number,
  mPerDegLat: number,
): [number, number] {
  const segLens: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < coords.length; i++) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    const d = Math.hypot((b[0] - a[0]) * mPerDegLon, (b[1] - a[1]) * mPerDegLat);
    segLens.push(d);
    total += d;
  }
  let rem = targetFrac * total;
  let lon = coords[0]![0];
  let lat = coords[0]![1];
  for (let i = 0; i < segLens.length; i++) {
    if (rem <= segLens[i]! + 1e-6) {
      const t = segLens[i]! > 0 ? Math.max(0, Math.min(1, rem / segLens[i]!)) : 0;
      lon = coords[i]![0] + (coords[i + 1]![0] - coords[i]![0]) * t;
      lat = coords[i]![1] + (coords[i + 1]![1] - coords[i]![1]) * t;
      break;
    }
    rem -= segLens[i]!;
  }
  return [lon, lat];
}

  it('aligns waterfall crest (uFlow = 0.24) within <= 2 m of [wf.lon, wf.lat] with exact width and icon 73', () => {
    const planetR = 6_371_000;
    const { river, wf, mPerDegLat, mPerDegLon } = makeStraightBrookWaterfallFixture(planetR);

    const { bars, labels } = buildWaterfallFeatures([wf], [river], planetR);
    expect(bars).toHaveLength(1);
    expect(labels).toHaveLength(1);
    const bar = bars[0]!;
    expect(bar.properties?.widthStart).toBeCloseTo(7, 3);
    expect(bar.properties?.widthEnd).toBeCloseTo(7, 3);
    expect(labels[0]!.properties?.category).toBe(63);

    // Measure arc length to uFlow = 0.24 along emitted waterfall polyline and check distance to [wf.lon, wf.lat].
    const coords = (bar.geometry as GeoJSON.LineString).coordinates as Array<[number, number]>;
    const b0 = Number(bar.properties?.blendStart ?? 0);
    const b1 = Number(bar.properties?.blendEnd ?? 1);
    const [crestLon, crestLat] = samplePolylineAtArcFraction(coords, (0.24 - b0) / (b1 - b0), mPerDegLon, mPerDegLat);
    const crestErrM = Math.hypot((crestLon - wf.lon) * mPerDegLon, (crestLat - wf.lat) * mPerDegLat);
    expect(crestErrM).toBeLessThanOrEqual(2.0);

    // Verify dedicated waterfall SDF icon (63 -> '\uE023', iconCategory = 73, textCategory = 63).
    expect(NATURAL_MARKER_CHARS[63]).toBe('\uE023');
    expect(NATURAL_MARKER_CHARS[63]).not.toBe(NATURAL_MARKER_CHARS[62]);
    const atlas = buildSdfGlyphAtlas('Silver Falls');
    expect(atlas.glyphs['\uE023']).toBeDefined();
    const symBuf = layoutTileSymbols(
      [{ id: 12, type: 1, tags: { name: 'Silver Falls', category: 63, minZoom: 5 }, geometry: [[2048, 2048]] }],
      atlas,
      8,
    );
    const cats = new Set<number>();
    for (let i = 9; i < symBuf.vertices.length; i += 10) cats.add(symBuf.vertices[i]!);
    expect(cats.has(73)).toBe(true);
    expect(cats.has(63)).toBe(true);
    expect(cats.has(72)).toBe(false);
  });

  it('emits zero bowtie / inverted triangles in extrudeVtLines on dense fractal lake rings at z8.3-z9.3', () => {
    // Construct a dense fractal ring with 2..7 tu segments and sharp cove zigzags (matching z8.3 lake rings).
    const ring: Array<[number, number]> = [];
    const segs = 96;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const r = 120 + 18 * Math.sin(a * 7) + 9 * Math.cos(a * 19) + (i % 2 === 0 ? 4 : -4);
      ring.push([2048 + Math.cos(a) * r, 2048 + Math.sin(a) * r]);
    }
    const buf = extrudeVtLines([
      { id: 1, type: 2, tags: { category: 2, scalarA: 1, scalarB: 0 }, geometry: [ring] },
    ]);
    const v = buf.vertices;
    const idx = buf.indices;
    expect(idx.length).toBeGreaterThan(0);

    // Simulate z8.3 extrusion (halfWidth = 4.5 tile units) and verify EVERY non-degenerate triangle
    // preserves canonical negative screen-space signed area (zero folded/inverted bowtie quads!).
    const halfW = 4.5;
    let invertedCount = 0;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i]! * 10;
      const b = idx[i + 1]! * 10;
      const c = idx[i + 2]! * 10;
      const ax = v[a]! + v[a + 2]! * halfW;
      const ay = v[a + 1]! + v[a + 3]! * halfW;
      const bx = v[b]! + v[b + 2]! * halfW;
      const by = v[b + 1]! + v[b + 3]! * halfW;
      const cx = v[c]! + v[c + 2]! * halfW;
      const cy = v[c + 1]! + v[c + 3]! * halfW;
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (cross > 1e-4) invertedCount++;
    }
    expect(invertedCount).toBe(0);
  });

  it('keeps tile-boundary mouthBlend continuous (< 1e-5) across x = 4096 | 0 and marks island-free polygons polyBacked', () => {
    // Build a river ribbon straddling exact longitude 0.0 (which is the tile boundary x=4096|0 at every z >= 1!).
    const z = 10;
    const txRight = 1 << (z - 1); // lon = 0.0 is left edge of txRight, right edge of txRight - 1
    const txLeft = txRight - 1;
    const [, nyCenter] = lonLatToMercatorNormalized(0, 20);
    const ty = Math.floor(nyCenter * (1 << z));

    const synthRiver = seamRiver();
    const synthState = {
      ...world2026,
      rivers: [synthRiver],
    };

    const leftTile = tileBundle(synthState, { z, x: txLeft, y: ty }).riverWater;
    const rightTile = tileBundle(synthState, { z, x: txRight, y: ty }).riverWater;
    expect(leftTile.indices.length).toBeGreaterThan(0);
    expect(rightTile.indices.length).toBeGreaterThan(0);

    // Sample 64 points along the shared vertical tile seam x = 4096 (left) vs x = 0 (right).
    let checked = 0;
    let maxDiff = 0;
    for (let k = 0; k < 64; k++) {
      const y = (k + 0.5) * (4096 / 64);
      const bL = evalMouthBlendAtX(leftTile.vertices, leftTile.indices, 4096, y);
      const bR = evalMouthBlendAtX(rightTile.vertices, rightTile.indices, 0, y);
      if (bL !== null && bR !== null) {
        checked++;
        maxDiff = Math.max(maxDiff, Math.abs(bL - bR));
      }
    }
    expect(checked).toBeGreaterThan(4);
    expect(maxDiff).toBeLessThan(1e-5);

    // Island-free RiverWaterPolygon reaches are drawn as polyBacked river lines (category 2, not 1).
    const directLines = tileBundle(synthState, { z, x: txLeft, y: ty }).riverLines;
    expect(directLines.vertices.length).toBeGreaterThan(0);
    for (let i = 7; i < directLines.vertices.length; i += 10) {
      expect(directLines.vertices[i]).toBe(2);
    }
  });

  it('leaves both fresh (category 2) and salt (category 3) lake shores open at narrow outflows & inflows', () => {
    const { minLon, maxLon, minLat, maxLat } = world2026.meta.bounds;
    const lat = (minLat + maxLat) / 2;
    const freshLon = minLon + (maxLon - minLon) * 0.3;
    const saltLon = minLon + (maxLon - minLon) * 0.7;
    const square = (lon: number): Array<[number, number]> => [
      [lon - 0.05, lat], [lon + 0.05, lat], [lon + 0.05, lat + 0.1], [lon - 0.05, lat + 0.1], [lon - 0.05, lat],
    ];
    // ~11 m full span: a half-span of ~5.5 m, under the old 20 m drop threshold.
    const narrowSpan = (lon: number): [[number, number], [number, number]] => [
      [lon - 0.00005, lat],
      [lon + 0.00005, lat],
    ];
    const lakes: WorldState['waterbodies'] = [
      { id: 9001, kind: 'freshwater-lake', surfaceElevationMeters: 200, polygonRings: [square(freshLon)] },
      { id: 9002, kind: 'saltwater-lake', surfaceElevationMeters: 120, polygonRings: [square(saltLon)] },
    ];
    const rivers: River[] = [
      {
        id: 1,
        name: 'Outflow',
        coordinates: new Float32Array([freshLon, lat, freshLon, lat - 0.05]),
        dischargeAtVertex: new Float32Array([10, 12]),
        mouthWaterbodyId: 0,
        sourceLakeWaterbodyId: 9001,
        sourceOpeningSpan: narrowSpan(freshLon),
        pinned: false,
      },
      {
        id: 2,
        name: 'Salt Inflow',
        coordinates: new Float32Array([saltLon, lat - 0.05, saltLon, lat]),
        dischargeAtVertex: new Float32Array([8, 10]),
        mouthWaterbodyId: 9002,
        mouthOpeningSpan: narrowSpan(saltLon),
        pinned: false,
      },
    ];
    // Distance (m) from the opening's middle to the nearest drawn lake-shore segment of `category`.
    const shoreGap = (state: WorldState, lon: number, category: number): number => {
      const coord = lonLatToTileXY(lon, lat, 15);
      const coasts = tileBundle(state, coord).staticVectors.lines.coastlines;
      return nearestDrawnSegmentMeters(coasts, coord, lon, lat, category, state.meta.planetRadiusMeters);
    };
    const withoutRivers: WorldState = { ...world2026, waterbodies: [...world2026.waterbodies, ...lakes], rivers: [] };
    const withRivers: WorldState = { ...withoutRivers, rivers };
    // Without the rivers each shore runs straight through the opening's middle.
    expect(shoreGap(withoutRivers, freshLon, 2)).toBeLessThan(1);
    expect(shoreGap(withoutRivers, saltLon, 3)).toBeLessThan(1);
    // With them, no shore is drawn across the narrow opening.
    expect(shoreGap(withRivers, freshLon, 2)).toBeGreaterThan(5);
    expect(shoreGap(withRivers, saltLon, 3)).toBeGreaterThan(5);
  });

  it('emits 0 lake-shore Voronoi border chains (isLandBorder === dryL && dryR) across all 5 templates', () => {
    const templates = ['continents', 'pangea', 'archipelago', 'shattered', 'mediterranean'] as const;
    for (const template of templates) {
      const w =
        template === 'continents'
          ? world2026
          : generateWorld({
              worldSeed: 42,
              template,
              targetCellCount: 2500,
              polityCount: 4,
              settlementCount: 10,
              transportTech: { rail: false, airship: false, teleportation: false },
            });
      const topo = buildVoronoiTopology(w);
      const { cells } = w;
      const graph = extractSmoothedRegionGraph(
        w,
        topo,
        (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.polityId[c]! : 0),
        12345,
      );
      const badChains = graph.chains.filter((ch) => ch.isLandBorder && !ch.isSmoothable);
      expect(badChains, `template ${template}`).toEqual([]);
    }
  });

  it('emits category 3 for saltwater-lake, route bridge/ferry spans, and peri-urban haul tracks (kind 39)', () => {
    const saltWorld = saltLakeAndSpansWorld(world2026);

    const { staticVectors } = tileBundle(saltWorld, lonLatToTileXY(1.1, 1.1, 8));
    // Polygon vertices: x, y, id, category, scalarA, scalarB.
    const lakeVerts = staticVectors.polygons.lakes.vertices;
    const saltLakeVerts: number[] = [];
    for (let i = 0; i < lakeVerts.length; i += POLYGON_VERTEX_FLOATS) if (lakeVerts[i + 2] === 999) saltLakeVerts.push(i);
    expect(saltLakeVerts.length).toBeGreaterThan(0);
    expect(saltLakeVerts.every((i) => lakeVerts[i + 3] === 3 && lakeVerts[i + 5] === 1)).toBe(true);
    const coasts = staticVectors.lines.coastlines;
    const saltShore = drawnLineSegments(coasts, lonLatToTileXY(1.1, 1.1, 8)).filter((seg) => lineVertexAttr(coasts, seg.vertex, 7) === 3);
    expect(saltShore.length).toBeGreaterThan(0);

    const sources = buildWorldGeoJsonSources(saltWorld);

    const route7001 = sources.routes.features.filter((f) => f.id === 7001);
    const scalarBs = new Set(route7001.map((f) => f.properties?.scalarB));
    expect(scalarBs.has(0)).toBe(true);
    expect(scalarBs.has(3)).toBe(true); // bridgeSpans
    expect(scalarBs.has(4)).toBe(true); // ferrySpans

    const rail7002 = sources.rails.features.filter((f) => f.id === 7002);
    // The rail route's bridge span is drawn as a bridge (its track count picks the bridge style).
    expect(rail7002.some((f) => f.properties?.bridge === 1)).toBe(true);

    // Verify CityPeriUrbanBelt.streets emits lineKind 39 into city-streets!
    const cityWorld = periUrbanTownWorld(world2026);
    const s0 = cityWorld.settlements[0]!;
    const coord = lonLatToTileXY(s0.lon, s0.lat, 12);
    const atlas = buildSdfGlyphAtlas('A');
    const compiled = compileCityTileLayers(
      cityWorld,
      coord,
      buildSettlementBBoxIndex(cityWorld),
      atlas,
      undefined,
      buildRuralSiteBBoxIndex(cityWorld),
    );
    const streetVerts = compiled.lines['city-streets']!.vertices;
    expect(streetVerts.length).toBeGreaterThan(0);
    let foundHaulTrack = false;
    for (let i = 9; i < streetVerts.length; i += 10) {
      if (streetVerts[i] === 39) foundHaulTrack = true;
    }
    expect(foundHaulTrack).toBe(true);
  });
});
