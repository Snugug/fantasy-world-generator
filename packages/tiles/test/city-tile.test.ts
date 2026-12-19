// Expected values come from docs/superpowers/specs/2026-11-20-city-level-tile-rendering-design.md,
// not from the code. If a test fails, fix the code or change the spec first. Do not edit a value
// to match the output.
// - Section 3.1: the old 'settlements' polygon blob is gone; the glyph atlas holds every extra
//   label character.
// - Sections 3.2 and 4.3: city shapes are clipped at tile edges with no broken or empty triangles.
// - Sections 2.3 and 3.4: which city layers a zoom level carries (ward names from zoom 14).
// - Section 4.1: pointing inside a city finds the landmark, building and ward; nothing that fine
//   below zoom 11.
// - Section 4.4: time budgets: a report, not a test (city-tile.bench.ts, `pnpm bench`).
import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  haversineMeters,
  localMetersToLonLat,
  lonLatToTileLocal,
  lonLatToTileXY,
} from '@fantasy-maps/core';
import {
  buildWorldGeoJsonSources,
  clipPolygonToRect,
  clipPolylineToRect,
  triangulateVtPolygons,
} from '../src/index.js';
import { cityTile, engine, fixture, landmarkParts, lonLat, pointInside } from './helpers/city-fixture.js';

/** Twice the area of each triangle of a polygon buffer (six numbers per vertex, x and y first). */
function doubledTriangleAreas(buffers: { vertices: Float32Array; indices: Uint32Array }): number[] {
  const { vertices, indices } = buffers;
  const areas: number[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t]! * 6;
    const b = indices[t + 1]! * 6;
    const c = indices[t + 2]! * 6;
    areas.push(
      Math.abs(
        (vertices[b]! - vertices[a]!) * (vertices[c + 1]! - vertices[a + 1]!) -
          (vertices[c]! - vertices[a]!) * (vertices[b + 1]! - vertices[a + 1]!),
      ),
    );
  }
  return areas;
}

describe('map sources and glyphs', () => {
  it('there is no settlements polygon source any more', () => {
    expect(Object.keys(buildWorldGeoJsonSources(fixture().world))).not.toContain('settlements');
  });

  it('the glyph atlas holds every extra character that institution and ward names can use', () => {
    const { glyphs } = fixture().pipeline.glyphAtlas;
    expect(Array.from(ARCHITECTURAL_LABEL_EXTRA_CHARS).filter((ch) => !glyphs[ch])).toEqual([]);
  });
});

describe('clipping at tile edges', () => {
  it('a courtyard building split by a tile edge is filled on both sides with no broken or empty triangle', () => {
    // The building straddles x = 4096, the right edge of the tile; its courtyard does too.
    const outer: Array<[number, number]> = [[3950, 1900], [4240, 1900], [4240, 2200], [3950, 2200], [3950, 1900]];
    const courtyard: Array<[number, number]> = [[4020, 1980], [4020, 2120], [4170, 2120], [4170, 1980], [4020, 1980]];
    const tags = { category: 0, scalarA: 21, scalarB: 130 };
    const halves = [
      [-128, 4096],
      [4096, 4352],
    ].map(([minX, maxX], id) => ({
      id,
      type: 3 as const,
      tags,
      geometry: [
        clipPolygonToRect(outer, minX!, -128, maxX!, 4224, true)!,
        clipPolygonToRect(courtyard, minX!, -128, maxX!, 4224, false)!,
      ],
    }));

    const filled = triangulateVtPolygons(halves);
    const areas = doubledTriangleAreas(filled);
    expect(filled.vertices.every((v) => Number.isFinite(v))).toBe(true);
    // The building is 290 x 300 with a 150 x 140 courtyard: 87,000 - 21,000 = 66,000 filled.
    expect(areas.reduce((sum, a) => sum + a, 0) / 2).toBeCloseTo(66_000, 0);
    expect(Math.min(...areas)).toBeGreaterThan(1e-6);
  });

  it('a street that leaves a tile and comes back is cut into two pieces, each ending on the tile edge', () => {
    const street: Array<[number, number]> = [[3900, 1000], [4200, 1000], [4200, 1300], [3900, 1300]];
    const pieces = clipPolylineToRect(street, 0, 0, 4096, 4096);
    expect(pieces.map((piece) => piece.map(([x, y]) => [Math.round(x * 1e4) / 1e4, y]))).toEqual([
      [[3900, 1000], [4096, 1000]],
      [[4096, 1300], [3900, 1300]],
    ]);
  });
});

describe('city layers by zoom', () => {
  const vertexCount = (zoom: number, kind: 'polygons' | 'lines' | 'symbols', layer: string) =>
    cityTile(zoom)[kind][layer]!.vertices.length;

  it('at zoom 6 a tile over the city carries no city geometry at all', () => {
    const tile = cityTile(6);
    const cityLayers = [
      tile.polygons['city-ground'],
      tile.polygons['city-water'],
      tile.polygons['city-buildings'],
      tile.lines['city-streets'],
      tile.lines['city-walls'],
      tile.lines['city-details'],
      tile.symbols['city-micro-labels'],
    ];
    expect(cityLayers.map((layer) => layer!.vertices.length)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('at zoom 8 there are still no buildings, building outlines or ward names', () => {
    expect(vertexCount(8, 'polygons', 'city-buildings')).toBe(0);
    expect(vertexCount(8, 'lines', 'city-details')).toBe(0);
    expect(vertexCount(8, 'symbols', 'city-micro-labels')).toBe(0);
  });

  it.each([10, 12, 15, 16, 20])('at zoom %i the city has ground, buildings and streets', (zoom) => {
    expect(vertexCount(zoom, 'polygons', 'city-ground')).toBeGreaterThan(0);
    expect(vertexCount(zoom, 'polygons', 'city-buildings')).toBeGreaterThan(0);
    expect(vertexCount(zoom, 'lines', 'city-streets')).toBeGreaterThan(0);
  });

  it.each([12, 15, 16, 20])('at zoom %i buildings have outlines', (zoom) => {
    expect(vertexCount(zoom, 'lines', 'city-details')).toBeGreaterThan(0);
  });

  it('ward and landmark names are not in a zoom 12 tile', () => {
    expect(vertexCount(12, 'symbols', 'city-micro-labels')).toBe(0);
  });

  it.each([15, 16, 20])('ward and landmark names are in a zoom %i tile', (zoom) => {
    expect(vertexCount(zoom, 'symbols', 'city-micro-labels')).toBeGreaterThan(0);
  });

  it.each([12, 15, 16, 20])('at zoom %i no city polygon has a broken coordinate or an empty triangle', (zoom) => {
    const layers = (['city-ground', 'city-water', 'city-buildings'] as const).map((layer) => cityTile(zoom).polygons[layer]!);
    expect(layers.every((layer) => layer.vertices.every((v) => Number.isFinite(v)))).toBe(true);
    let minArea = Infinity;
    for (const layer of layers) {
      for (const area of doubledTriangleAreas(layer)) {
        if (area < minArea) minArea = area;
      }
    }
    expect(minArea).toBeGreaterThan(1e-6);
  });

});

describe('pointing inside a city', () => {

  it('at zoom 8 pointing at the city centre finds the city and its culture, but no ward, landmark or building', () => {
    const { city } = fixture();
    const hit = engine().queryFeaturesAt(city.lon, city.lat, 8);
    expect(hit.settlement?.id).toBe(city.id);
    expect(hit.culture?.id).toBe(city.cultureId);
    expect([hit.ward, hit.landmark, hit.building]).toEqual([null, null, null]);
  });

  it('at zoom 16 pointing at a landmark finds that landmark', () => {
    const { shape, x, y } = pointInside(landmarkParts());
    const [lon, lat] = lonLat(x, y);
    expect(engine().queryFeaturesAt(lon, lat, 16).landmark?.institutionId).toBe(shape.landmark.institutionId);
  });

  it('at zoom 16 pointing at an ordinary building finds that building and the ward it stands in', () => {
    const { shape, x, y } = pointInside(fixture().geometry.buildings, landmarkParts());
    const [lon, lat] = lonLat(x, y);
    const hit = engine().queryFeaturesAt(lon, lat, 16);
    expect(hit.building?.id).toBe(shape.id);
    expect(hit.ward?.id).toBe(shape.wardId);
  });

});

describe('roads and rail arriving at a city', () => {
  // A zoom 14 tile over the centre lies wholly inside the city, so it holds no road at all and
  // proves nothing; at zooms 11 and 12 the tile also shows the roads arriving.
  it.each([11, 12])('at zoom %i no road vertex lies inside the city: roads stop at its edge, where the streets take over', (zoom) => {
    const { world, city, geometry } = fixture();
    const coord = lonLatToTileXY(city.lon, city.lat, zoom);
    const [centreX, centreY] = lonLatToTileLocal(city.lon, city.lat, coord);
    // How many tile units one metre covers at this zoom and latitude.
    const [unitLon] = localMetersToLonLat(city.lon, city.lat, 1, 0, world.meta.planetRadiusMeters);
    const unitsPerMetre = lonLatToTileLocal(unitLon, city.lat, coord)[0] - centreX;
    const keepOut = geometry.transitHubs!.roadHandOffRadiusM * 0.85 * unitsPerMetre;

    // Line vertices are ten numbers: x, y first, category eighth. Categories above 3 are sea and
    // river lanes, which run on to the harbour.
    const roads = cityTile(zoom).lines['routes']!.vertices;
    const distances: number[] = [];
    for (let i = 0; i + 9 < roads.length; i += 10) {
      if (roads[i + 7]! <= 3.5) distances.push(Math.hypot(roads[i]! - centreX, roads[i + 1]! - centreY));
    }
    expect(distances.length).toBeGreaterThan(0);
    expect(Math.min(...distances)).toBeGreaterThanOrEqual(keepOut);
  });

  it.each(['routes', 'rails', 'rail-services', 'airships', 'teleportation'] as const)(
    'bending %s lines towards the city leaves no broken coordinate',
    (source) => {
      expect(cityTile(14).lines[source]!.vertices.every((v) => Number.isFinite(v))).toBe(true);
    },
  );

function pointInRing(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInLandmass(landmassPolygons: ReadonlyArray<ReadonlyArray<[number, number]>>, px: number, py: number): boolean {
  let parity = 0;
  for (const ring of landmassPolygons) {
    if (pointInRing(px, py, ring)) parity ^= 1;
  }
  return parity === 1;
}

function distToRiverMeters(
  rivers: ReadonlyArray<{ coordinates: Float32Array }>,
  planetRadiusMeters: number,
  px: number,
  py: number,
): number {
  let best = Infinity;
  for (const rv of rivers) {
    const c = rv.coordinates;
    for (let i = 0; i + 3 < c.length; i += 2) {
      const ax = c[i]!;
      const ay = c[i + 1]!;
      const dx = c[i + 2]! - ax;
      const dy = c[i + 3]! - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
      const d = haversineMeters(px, py, ax + t * dx, ay + t * dy, planetRadiusMeters);
      if (d < best) best = d;
    }
  }
  return best;
}

function auditWaterRouteTileForSettlement(
  world: ReturnType<typeof fixture>['world'],
  pipeline: ReturnType<typeof fixture>['pipeline'],
  s: { name: string; lon: number; lat: number },
  z: number,
  onLand: string[],
): { seaSegs: number; riverSegs: number } {
  const scale = 2 ** z;
  const coord = lonLatToTileXY(s.lon, s.lat, z);
  const { payload } = pipeline.getTile(coord);
  const buf = payload.lines['routes'];
  if (!buf || buf.indices.length === 0) return { seaSegs: 0, riverSegs: 0 };
  const v = buf.vertices;
  const idx = buf.indices;
  let seaSegs = 0;
  let riverSegs = 0;
  for (let ii = 0; ii < idx.length; ii += 6) {
    const v0 = idx[ii]! * 10;
    const v1 = idx[ii + 2]! * 10;
    // category 4: scalarB 1 = sea lane, scalarB 2 = river route
    if (!(v[v0 + 7]! > 3.5)) continue;
    const isRiver = v[v0 + 9]! > 1.5;
    const nx0 = (coord.x + v[v0]! / 4096) / scale;
    const ny0 = (coord.y + v[v0 + 1]! / 4096) / scale;
    const nx1 = (coord.x + v[v1]! / 4096) / scale;
    const ny1 = (coord.y + v[v1 + 1]! / 4096) / scale;
    const lonMid = ((nx0 + nx1) * 0.5) * 360 - 180;
    const nMid = Math.PI - 2 * Math.PI * ((ny0 + ny1) * 0.5);
    const latMid = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(nMid) - Math.exp(-nMid)));
    if (isRiver) {
      riverSegs++;
      if (
        pointInLandmass(world.landmassPolygons, lonMid, latMid) &&
        distToRiverMeters(world.rivers, world.meta.planetRadiusMeters, lonMid, latMid) > 1500
      ) {
        onLand.push(`${s.name} river route ${v[v0 + 6]} seg midpoint off-river on land`);
        break;
      }
    } else {
      seaSegs++;
      if (pointInLandmass(world.landmassPolygons, lonMid, latMid)) {
        onLand.push(`${s.name} sea route ${v[v0 + 6]} seg midpoint on land`);
        break;
      }
    }
  }
  return { seaSegs, riverSegs };
}

  it('at city zoom, compiled sea and river route segments around water settlements stay off dry land', () => {
    const { world, pipeline } = fixture();
    const waterSettlements = world.settlements.filter((s) =>
      world.routes.some(
        (r) => (r.medium === 'sea' || r.medium === 'river') && (r.fromSettlementId === s.id || r.toSettlementId === s.id),
      ),
    );
    expect(waterSettlements.length).toBeGreaterThan(0);

    let seaSegsChecked = 0;
    let riverSegsChecked = 0;
    const onLand: string[] = [];
    const sampledSettlements = [
      ...waterSettlements.filter((s) =>
        world.routes.some((r) => r.medium === 'river' && (r.fromSettlementId === s.id || r.toSettlementId === s.id)),
      ),
      ...waterSettlements.filter((s) =>
        !world.routes.some((r) => r.medium === 'river' && (r.fromSettlementId === s.id || r.toSettlementId === s.id)),
      ),
    ].slice(0, 24);
    for (const s of sampledSettlements) {
      const counts = auditWaterRouteTileForSettlement(world, pipeline, s, 11, onLand);
      seaSegsChecked += counts.seaSegs;
      riverSegsChecked += counts.riverSegs;
    }
    expect(seaSegsChecked).toBeGreaterThan(0);
    if (world.routes.some((r) => r.medium === 'river')) {
      expect(riverSegsChecked).toBeGreaterThan(0);
    }
    expect(onLand).toEqual([]);
  });
});
