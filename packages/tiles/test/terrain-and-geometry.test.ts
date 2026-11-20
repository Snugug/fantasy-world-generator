import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized, lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildTerrainFieldTile,
  buildWorldGeoJsonSources,
  extrudeVtLines,
  getCellKdIndex,
  groupRingsIntoPolygons,
  sampleWorldTerrainAt,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
  TilePipeline,
  triangulateVtPolygons,
} from '../src/index.js';

describe('Terrain-Field Skirt Seam Continuity & Vector Buffers', () => {
  it('uses 258x258 (256 inner + 2 skirt) terrain tiles and matches 1px border skirt texels identically across adjacent tiles', () => {
    expect(TERRAIN_TILE_INNER).toBe(256);
    expect(TERRAIN_TILE_SIZE).toBe(258);

    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const centerTile = lonLatToTileXY(4, 46, 5);
    const rightTile = { z: 5, x: centerTile.x + 1, y: centerTile.y };

    const leftBuf = buildTerrainFieldTile(world, centerTile);
    const rightBuf = buildTerrainFieldTile(world, rightTile);
    expect(leftBuf.length).toBe(TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4);

    // Interior right column of leftTile (col = 256) must match left skirt of rightTile (col = 0)
    // Interior left column of rightTile (col = 1) must match right skirt of leftTile (col = 257)
    for (let row = 1; row <= TERRAIN_TILE_INNER; row++) {
      const leftInteriorIdx = (row * TERRAIN_TILE_SIZE + TERRAIN_TILE_INNER) * 4;
      const rightSkirtIdx = (row * TERRAIN_TILE_SIZE + 0) * 4;
      expect(leftBuf[leftInteriorIdx]).toBeCloseTo(rightBuf[rightSkirtIdx]!, 4);

      const leftSkirtIdx = (row * TERRAIN_TILE_SIZE + TERRAIN_TILE_INNER + 1) * 4;
      const rightInteriorIdx = (row * TERRAIN_TILE_SIZE + 1) * 4;
      expect(leftBuf[leftSkirtIdx]).toBeCloseTo(rightBuf[rightInteriorIdx]!, 4);
    }
  });

  it('maintains smooth non-zero C1 slope right through inclined Voronoi cell centers (zero 1/u^2 pimples)', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const kd = getCellKdIndex(world);
    const { mesh, cells } = world;

    let testedCells = 0;
    for (let c = 0; c < mesh.cellCount && testedCells < 20; c++) {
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

      const [hLeft] = sampleWorldTerrainAt(world, kd, lon - 0.002, lat);
      const [hCenter] = sampleWorldTerrainAt(world, kd, lon, lat);
      const [hRight] = sampleWorldTerrainAt(world, kd, lon + 0.002, lat);

      expect((hCenter - hLeft) * (hRight - hCenter)).toBeGreaterThan(0);
      expect(Math.min(Math.abs(hCenter - hLeft), Math.abs(hRight - hCenter))).toBeGreaterThan(0.02);
      testedCells++;
    }

    expect(testedCells).toBeGreaterThan(0);
  });

  it('has no sharp step discontinuity across meta.bounds and keeps coastal land relief non-negative', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const kd = getCellKdIndex(world);
    const { minLon, maxLon, minLat, maxLat } = world.meta.bounds;
    const midLat = (minLat + maxLat) * 0.5;
    const midLon = (minLon + maxLon) * 0.5;

    // Step across minLon, maxLon, minLat, maxLat in tiny 0.01 deg increments: no rectangular jump!
    for (const [lonA, latA, lonB, latB] of [
      [minLon + 0.005, midLat, minLon - 0.005, midLat],
      [maxLon - 0.005, midLat, maxLon + 0.005, midLat],
      [midLon, minLat + 0.005, midLon, minLat - 0.005],
      [midLon, maxLat - 0.005, midLon, maxLat + 0.005],
    ] as const) {
      const inside = sampleWorldTerrainAt(world, kd, lonA, latA);
      const outside = sampleWorldTerrainAt(world, kd, lonB, latB);
      expect(Math.abs(inside[0] - outside[0])).toBeLessThan(80);
    }

    // Coastal midpoint between a land cell and an adjacent ocean cell must keep non-negative land relief
    let testedCoastalMidpoints = 0;
    for (let c = 0; c < world.mesh.cellCount && testedCoastalMidpoints < 25; c++) {
      if (world.cells.elevationMeters[c]! < 15) continue;
      const ns = world.mesh.cellNeighborOffsets[c]!;
      const ne = world.mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = world.mesh.cellNeighborIds[i]!;
        if (world.cells.elevationMeters[nb]! < -50) {
          const coastLon = (world.mesh.cellLon[c]! + world.mesh.cellLon[nb]!) * 0.5;
          const coastLat = (world.mesh.cellLat[c]! + world.mesh.cellLat[nb]!) * 0.5;
          const [elev] = sampleWorldTerrainAt(world, kd, coastLon, coastLat);
          expect(elev).toBeGreaterThanOrEqual(0);
          testedCoastalMidpoints++;
          break;
        }
      }
    }
    expect(testedCoastalMidpoints).toBeGreaterThan(0);
  });

  it('groups nested polygon rings into outer rings with interior sea holes and island outer rings', () => {
    const continent: Array<[number, number]> = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]];
    const inlandSea: Array<[number, number]> = [[4, 4], [16, 4], [16, 16], [4, 16], [4, 4]];
    const seaIsland: Array<[number, number]> = [[8, 8], [12, 8], [12, 12], [8, 12], [8, 8]];
    const islandPond: Array<[number, number]> = [[9, 9], [11, 9], [11, 11], [9, 11], [9, 9]];

    const grouped = groupRingsIntoPolygons([islandPond, seaIsland, continent, inlandSea]);
    expect(grouped.length).toBe(2);

    // One polygon is [continent, inlandSea], the other is [seaIsland, islandPond]
    const ringCounts = grouped.map((p) => p.length);
    expect(ringCounts).toEqual([2, 2]);

    const largestPoly = grouped.find((p) => p[0]!.some(([x, y]) => x === 0 && y === 0));
    expect(largestPoly).toBeDefined();
    expect(largestPoly![1]!.some(([x, y]) => x === 4 && y === 4)).toBe(true);

    const islandPoly = grouped.find((p) => p[0]!.some(([x, y]) => x === 8 && y === 8));
    expect(islandPoly).toBeDefined();
    expect(islandPoly![1]!.some(([x, y]) => x === 9 && y === 9)).toBe(true);
  });

  it('tapers rivers per-vertex using isTaperedRiver and mapbox_clip_start / mapbox_clip_end seamlessly', () => {
    const upstreamTile = extrudeVtLines([
      {
        id: 11,
        type: 2,
        tags: {
          category: 1,
          scalarA: 80,
          scalarB: 0.8,
          isTaperedRiver: 1,
          mapbox_clip_start: 0.0,
          mapbox_clip_end: 0.5,
        },
        geometry: [[[100, 100], [500, 300], [900, 500]]],
      },
    ]);

    const downstreamTile = extrudeVtLines([
      {
        id: 11,
        type: 2,
        tags: {
          category: 1,
          scalarA: 80,
          scalarB: 0.8,
          isTaperedRiver: 1,
          mapbox_clip_start: 0.5,
          mapbox_clip_end: 1.0,
        },
        geometry: [[[0, 500], [400, 700], [800, 900]]],
      },
    ]);

    const upStartScalarA = upstreamTile.vertices[0 * 10 + 8]!;
    const upMidScalarA = upstreamTile.vertices[2 * 10 + 8]!;
    const upEndScalarA = upstreamTile.vertices[4 * 10 + 8]!;
    const downStartScalarA = downstreamTile.vertices[0 * 10 + 8]!;
    const downEndScalarA = downstreamTile.vertices[4 * 10 + 8]!;

    expect(upStartScalarA).toBeCloseTo(0.8, 4);
    expect(upMidScalarA).toBeCloseTo(0.8 + (80 - 0.8) * 0.25, 4);
    expect(upEndScalarA).toBeCloseTo(0.8 + (80 - 0.8) * 0.5, 4);
    expect(downStartScalarA).toBeCloseTo(upEndScalarA, 4);
    expect(downEndScalarA).toBeCloseTo(80, 4);

    // Verify world-geojson splits rivers into seamless <=6-vertex sub-reaches with monotonic downstream discharge
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    expect(world.rivers.length).toBeGreaterThan(0);
    const sources = buildWorldGeoJsonSources(world);
    expect(sources.rivers.features.length).toBeGreaterThan(world.rivers.length);

    const reachesByRiverId = new Map<number, GeoJSON.Feature[]>();
    for (const feat of sources.rivers.features) {
      const rid = Number(feat.id);
      const list = reachesByRiverId.get(rid) ?? [];
      list.push(feat);
      reachesByRiverId.set(rid, list);

      const coords = (feat.geometry as GeoJSON.LineString).coordinates;
      expect(coords.length).toBeGreaterThanOrEqual(2);
      expect(coords.length).toBeLessThanOrEqual(6);
      const scalarA = Number(feat.properties?.scalarA);
      const scalarB = Number(feat.properties?.scalarB);
      expect(feat.properties?.isTaperedRiver).toBe(1);
      expect(feat.properties?.category).toBe(1);
      expect(scalarA).toBeGreaterThanOrEqual(scalarB - 1e-6);
    }

    let checkedMultiReachRivers = 0;
    for (const r of world.rivers) {
      const reaches = reachesByRiverId.get(r.id) ?? [];
      expect(reaches.length).toBeGreaterThanOrEqual(1);
      if (reaches.length >= 2) {
        checkedMultiReachRivers++;
        for (let k = 0; k < reaches.length - 1; k++) {
          const prevCoords = (reaches[k]!.geometry as GeoJSON.LineString).coordinates;
          const nextCoords = (reaches[k + 1]!.geometry as GeoJSON.LineString).coordinates;
          const prevEnd = prevCoords[prevCoords.length - 1]!;
          const nextStart = nextCoords[0]!;
          // Seamless shared endpoint coordinate and continuous discharge at confluence/reach boundary
          expect(nextStart[0]).toBeCloseTo(prevEnd[0]!, 6);
          expect(nextStart[1]).toBeCloseTo(prevEnd[1]!, 6);
          expect(Number(reaches[k + 1]!.properties?.scalarB)).toBeCloseTo(
            Number(reaches[k]!.properties?.scalarA),
            5,
          );
        }
        // Headwater discharge is strictly narrower than downstream mouth discharge on growing rivers
        const firstB = Number(reaches[0]!.properties?.scalarB);
        const lastA = Number(reaches[reaches.length - 1]!.properties?.scalarA);
        if (r.dischargeAtVertex[r.dischargeAtVertex.length - 1]! > r.dischargeAtVertex[0]! + 0.1) {
          expect(lastA).toBeGreaterThan(firstB);
        }
      }
    }
    expect(checkedMultiReachRivers).toBeGreaterThan(0);

    // Also verify end-to-end TilePipeline uses lineMetrics so river vertices taper upstream -> downstream
    const pipeline = new TilePipeline(world);
    const river = world.rivers.find((r) => r.dischargeAtVertex[r.dischargeAtVertex.length - 1]! > r.dischargeAtVertex[0]! + 1) ?? world.rivers[0]!;
    const tileCoord = lonLatToTileXY(river.coordinates[0]!, river.coordinates[1]!, 4);
    const { payload } = pipeline.getTile(tileCoord);
    const rv = payload.lines.rivers!.vertices;
    expect(rv.length).toBeGreaterThan(20);
  });

  it('triangulates polygons with holes and extrudes mitered polylines without NaNs', () => {
    const poly = triangulateVtPolygons([
      {
        id: 7,
        type: 3,
        tags: { category: 2, scalarA: 0.8, scalarB: 0.1 },
        geometry: [
          [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]],
          [[250, 250], [250, 750], [750, 750], [750, 250], [250, 250]],
        ],
      },
    ]);
    expect(poly.vertices.length % 6).toBe(0);
    expect(poly.indices.length).toBeGreaterThanOrEqual(6);
    expect(poly.vertices.every((v) => Number.isFinite(v))).toBe(true);

    const line = extrudeVtLines([
      {
        id: 3,
        type: 2,
        tags: { category: 1, scalarA: 24.5, scalarB: 1 },
        geometry: [[[100, 100], [500, 120], [900, 600]]],
      },
    ]);
    expect(line.vertices.length % 10).toBe(0);
    expect(line.indices.length).toBeGreaterThanOrEqual(6);
    expect(line.vertices.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('builds complete GeoJSON FeatureCollections including map-ocean, map-frame, dissolved smooth biomes/polities, and border-free coastlines', () => {
    const world = generateWorld({
      worldSeed: 55,
      targetCellCount: 1600,
      template: 'mediterranean',
      polityCount: 4,
      settlementCount: 20,
    });
    const sources = buildWorldGeoJsonSources(world);

    expect(Object.keys(sources).sort()).toEqual([
      'airships',
      'biomes',
      'borders',
      'cell-labels',
      'cells',
      'city-labels',
      'coastlines',
      'country-labels',
      'lakes',
      'landmass',
      'map-frame',
      'map-ocean',
      'polities',
      'rail-services',
      'rails',
      'rivers',
      'routes',
      'settlements',
      'teleportation',
    ]);
    expect(sources['map-ocean']?.features.length).toBe(1);
    expect(sources['map-ocean']?.features[0]?.geometry.type).toBe('Polygon');
    expect(sources['map-frame']?.features.length).toBe(1);
    expect(sources['map-frame']?.features[0]?.geometry.type).toBe('LineString');

    expect(sources.landmass?.features.length).toBeGreaterThan(0);
    expect(sources.coastlines?.features.length).toBeGreaterThan(0);
    expect(sources.biomes?.features.length).toBeGreaterThan(0);
    expect(sources.polities?.features.length).toBeGreaterThan(0);
    expect(sources.borders?.features.length).toBeGreaterThan(0);
    expect(sources.settlements?.features.length).toBe(world.settlements.length);

    // Boundary-touching landmass coastline test: landmass touches meta.bounds,
    // yet coastlines has ZERO segments with both endpoints on the same meta.bounds edge!
    const { minLon, minLat, maxLon, maxLat } = world.meta.bounds;
    const epsLon = (maxLon - minLon) * 1e-4;
    const epsLat = (maxLat - minLat) * 1e-4;
    const onSameBound = (p0: number[], p1: number[]): boolean =>
      (Math.abs(p0[0]! - minLon) <= epsLon && Math.abs(p1[0]! - minLon) <= epsLon) ||
      (Math.abs(p0[0]! - maxLon) <= epsLon && Math.abs(p1[0]! - maxLon) <= epsLon) ||
      (Math.abs(p0[1]! - minLat) <= epsLat && Math.abs(p1[1]! - minLat) <= epsLat) ||
      (Math.abs(p0[1]! - maxLat) <= epsLat && Math.abs(p1[1]! - maxLat) <= epsLat);

    let landmassTouchesBounds = false;
    for (const f of sources.landmass?.features ?? []) {
      const rings = (f.geometry as GeoJSON.Polygon).coordinates;
      for (const ring of rings) {
        for (let i = 0; i + 1 < ring.length; i++) {
          if (onSameBound(ring[i]!, ring[i + 1]!)) {
            landmassTouchesBounds = true;
            break;
          }
        }
      }
    }
    expect(landmassTouchesBounds).toBe(true);

    for (const f of sources.coastlines?.features ?? []) {
      const coords = (f.geometry as GeoJSON.LineString).coordinates;
      expect(coords.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i + 1 < coords.length; i++) {
        expect(onSameBound(coords[i]!, coords[i + 1]!)).toBe(false);
      }
    }

    // Dissolved smooth polygons for biomes and polities (far fewer than per-cell Voronoi polygons)
    let landCellCount = 0;
    let claimedCellCount = 0;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (world.cells.elevationMeters[c]! >= 0 && world.cells.waterbodyId[c] === -1) {
        landCellCount++;
        if (world.cells.polityId[c]! > 0) claimedCellCount++;
      }
    }
    expect(sources.biomes!.features.length).toBeLessThan(landCellCount * 0.25);
    expect(sources.polities!.features.length).toBeLessThan(claimedCellCount * 0.1);
    expect(
      sources.biomes!.features.some(
        (f) => ((f.geometry as GeoJSON.Polygon).coordinates[0]?.length ?? 0) >= 24,
      ),
    ).toBe(true);
    expect(
      sources.polities!.features.some(
        (f) => ((f.geometry as GeoJSON.Polygon).coordinates[0]?.length ?? 0) >= 24,
      ),
    ).toBe(true);

    const cityLabels = sources['city-labels']?.features ?? [];
    const countryLabels = sources['country-labels']?.features ?? [];
    expect(cityLabels.length).toBe(world.settlements.length);
    expect(countryLabels.length).toBeGreaterThan(0);
    for (const rl of countryLabels) {
      expect(rl.properties?.category).toBe(5);
      expect(rl.properties?.priority).toBe(100);
      expect(rl.properties?.minZoom).toBe(0);
      expect(rl.properties?.maxZoom).toBeUndefined();
    }

    const capitals = cityLabels.filter((f) => f.properties?.tier === 'capital');
    const nonCapitals = cityLabels.filter((f) => f.properties?.tier !== 'capital');
    expect(capitals.length).toBeGreaterThan(0);
    expect(nonCapitals.length).toBeGreaterThan(0);
    for (const cap of capitals) {
      expect(cap.properties?.category).toBe(4);
      expect(cap.properties?.minZoom).toBe(0);
      expect(cap.properties?.priority).toBe(40);
    }
    for (const nc of nonCapitals) {
      const id = Number(nc.id);
      const expectedPriority = 20 + ((Math.imul(id, 2654435761) >>> 0) / 4294967296) * 0.99;
      expect(Number(nc.properties?.category)).toBeLessThanOrEqual(3);
      expect(nc.properties?.minZoom).toBe(4);
      expect(nc.properties?.priority).toBeCloseTo(expectedPriority, 10);
    }

    // Verify all non-capital tiers (provincial/3, municipal/2, none/1) share uniform minZoom=4 and identical id-hash priority independent of tier/population
    const probeBase = world.settlements.find((s) => s.administrativeTier !== 'capital') ?? world.settlements[0]!;
    const variantWorld = {
      ...world,
      settlements: [
        { ...probeBase, id: 777, administrativeTier: 'provincial' as const, population: 25_000 },
        { ...probeBase, id: 777, administrativeTier: 'municipal' as const, population: 4_000 },
        { ...probeBase, id: 777, administrativeTier: 'none' as const, population: 350 },
      ],
    };
    const variantCities = buildWorldGeoJsonSources(variantWorld)['city-labels']!.features;
    expect(variantCities.map((f) => f.properties?.category)).toEqual([3, 2, 1]);
    expect(variantCities.map((f) => f.properties?.minZoom)).toEqual([4, 4, 4]);
    const expected777Priority = 20 + ((Math.imul(777, 2654435761) >>> 0) / 4294967296) * 0.99;
    expect(variantCities[0]?.properties?.priority).toBeCloseTo(expected777Priority, 12);
    expect(variantCities[1]?.properties?.priority).toBe(variantCities[0]?.properties?.priority);
    expect(variantCities[2]?.properties?.priority).toBe(variantCities[0]?.properties?.priority);
  });

  it('samples exact cell elevation at Voronoi cell centers without truncating kd.within results', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const kd = getCellKdIndex(world);
    const { bounds } = world.meta;

    let checkedCount = 0;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      const lon = world.mesh.cellLon[c]!;
      const lat = world.mesh.cellLat[c]!;
      if (lon < bounds.minLon || lon > bounds.maxLon || lat < bounds.minLat || lat > bounds.maxLat) {
        continue;
      }
      const [elev, precip, temp, landMask] = sampleWorldTerrainAt(world, kd, lon, lat);
      const expectedElev = world.cells.elevationMeters[c]!;
      expect(elev).toBeCloseTo(expectedElev, 4);
      expect(precip).toBeCloseTo(world.cells.precipMm[c]!, 4);
      expect(temp).toBeCloseTo(world.cells.tempMeanC[c]!, 4);
      expect(landMask).toBe(expectedElev >= 0 ? 1 : 0);
      checkedCount++;
    }
    expect(checkedCount).toBeGreaterThan(1000);
  });

  it('emits smoothed multi-vertex frontier and inter-polity border chains regardless of whether nb < c or nb > c', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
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

    const sources = buildWorldGeoJsonSources(world);
    const borders = sources.borders?.features ?? [];
    const frontierBorders = borders.filter((f) => f.properties?.scalarA === 1);
    const interPolityBorders = borders.filter((f) => f.properties?.scalarA === 2);

    expect(frontierBorders.length).toBeGreaterThan(0);
    expect(interPolityBorders.length).toBeGreaterThan(0);
    expect(
      borders.some((f) => ((f.geometry as GeoJSON.LineString).coordinates.length ?? 0) >= 6),
    ).toBe(true);

    // Every shared Voronoi vertex of unclaimedTarget (bounding both nb < target and nb > target sides)
    // must appear or lie closely along the emitted frontier border chains!
    const frontierPts: Array<[number, number]> = [];
    for (const f of frontierBorders) {
      for (const p of (f.geometry as GeoJSON.LineString).coordinates) {
        frontierPts.push([p[0]!, p[1]!]);
      }
    }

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

  it('separates rails, airships, and teleportation routes into dedicated GeoJSON & TilePipeline line sources while keeping routes strictly surface/maritime', () => {
    const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
    const s0 = world.settlements[0]!;
    const s1 = world.settlements[1]!;
    const coords = new Float32Array([s0.lon, s0.lat, (s0.lon + s1.lon) * 0.5, (s0.lat + s1.lat) * 0.5, s1.lon, s1.lat]);
    const cellPath = new Uint32Array([s0.cellId, s1.cellId]);

    const baseSurfaceCount = buildWorldGeoJsonSources(world).routes.features.length;

    world.routes.push(
      {
        id: 9001,
        medium: 'rail',
        surface: null,
        cellPath,
        coordinates: coords,
        fromSettlementId: s0.id,
        toSettlementId: s1.id,
        traffic: { trade: 12, administrative: 4, pilgrimage: 1, military: 2 },
        pinned: false,
      },
      {
        id: 9002,
        medium: 'airship',
        surface: null,
        cellPath,
        coordinates: coords,
        fromSettlementId: s0.id,
        toSettlementId: s1.id,
        traffic: { trade: 8, administrative: 3, pilgrimage: 0, military: 1 },
        pinned: false,
      },
      {
        id: 9003,
        medium: 'teleportation',
        surface: null,
        cellPath,
        coordinates: coords,
        fromSettlementId: s0.id,
        toSettlementId: s1.id,
        traffic: { trade: 5, administrative: 7, pilgrimage: 2, military: 0 },
        pinned: false,
      },
    );

    const sources = buildWorldGeoJsonSources(world);
    expect(sources.routes.features.length).toBe(baseSurfaceCount);
    expect(sources.routes.features.every((f) => Number(f.properties?.category) <= 4)).toBe(true);

    const railFeat = sources.rails.features.find((f) => f.id === 9001);
    expect(railFeat).toBeDefined();
    expect(railFeat?.properties).toEqual({ category: 5, scalarA: 16, scalarB: 0 });

    const airshipFeat = sources.airships.features.find((f) => f.id === 9002);
    expect(airshipFeat).toBeDefined();
    expect(airshipFeat?.properties).toEqual({ category: 6, scalarA: 11, scalarB: 0 });

    const teleFeat = sources.teleportation.features.find((f) => f.id === 9003);
    expect(teleFeat).toBeDefined();
    expect(teleFeat?.properties).toEqual({ category: 7, scalarA: 12, scalarB: 0 });

    // Teleportation also emits 28-vertex Mercator-round hub circles (category === 8) around linked settlements
    const hubCircles = sources.teleportation.features.filter((f) => f.properties?.category === 8);
    expect(hubCircles.length).toBeGreaterThanOrEqual(2);
    const s0Hub = hubCircles.find((f) => f.id === 200_000 + s0.id);
    const s1Hub = hubCircles.find((f) => f.id === 200_000 + s1.id);
    expect(s0Hub).toBeDefined();
    expect(s1Hub).toBeDefined();
    expect(s0Hub?.properties).toEqual({ category: 8, scalarA: 1, scalarB: 1 });

    const ringCoords = (s0Hub!.geometry as GeoJSON.LineString).coordinates;
    expect(ringCoords.length).toBe(28);
    expect(ringCoords[0]![0]).toBeCloseTo(ringCoords[27]![0]!, 8);
    expect(ringCoords[0]![1]).toBeCloseTo(ringCoords[27]![1]!, 8);

    // Check Web Mercator circularity around (s0.lon, s0.lat)
    const [cx, cy] = lonLatToMercatorNormalized(s0.lon, s0.lat);
    const mercRadii = ringCoords.slice(0, 27).map((pt) => {
      const [px, py] = lonLatToMercatorNormalized(pt[0]!, pt[1]!);
      return Math.hypot(px - cx, py - cy);
    });
    const minMercR = Math.min(...mercRadii);
    const maxMercR = Math.max(...mercRadii);
    expect(maxMercR / minMercR).toBeLessThan(1.005);

    const pipeline = new TilePipeline(world);
    const tileCoord = lonLatToTileXY(s0.lon, s0.lat, 5);
    const { payload } = pipeline.getTile(tileCoord);

    expect(payload.lines.rails!.vertices.length).toBeGreaterThan(0);
    expect(payload.lines.rails!.vertices[7]).toBe(5);
    expect(payload.lines.airships!.vertices.length).toBeGreaterThan(0);
    expect(payload.lines.airships!.vertices[7]).toBe(6);
    expect(payload.lines.teleportation!.vertices.length).toBeGreaterThan(0);
    expect(payload.lines.teleportation!.vertices[7]).toBe(7);
    const teleCategories = new Set<number>();
    const tv = payload.lines.teleportation!.vertices;
    for (let i = 7; i < tv.length; i += 10) {
      teleCategories.add(tv[i]!);
    }
    expect(teleCategories.has(7)).toBe(true);
    expect(teleCategories.has(8)).toBe(true);

    // Verify deduplication of shared physical rail segments so sleeper cross-ties never overdraw out-of-phase
    const seenGeoRailSegs = new Set<string>();
    const qPt = (p: number[]) => `${Math.round(p[0]! * 1e5)}:${Math.round(p[1]! * 1e5)}`;
    for (const f of sources.rails.features) {
      const line = (f.geometry as GeoJSON.LineString).coordinates;
      for (let i = 0; i < line.length - 1; i++) {
        const ka = qPt(line[i]!);
        const kb = qPt(line[i + 1]!);
        if (ka === kb) continue;
        const sk = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
        expect(seenGeoRailSegs.has(sk)).toBe(false);
        seenGeoRailSegs.add(sk);
      }
    }
  });
});

describe('Rail tunnels', () => {
  // A straight 7-point rail route far from every generated rail, so no segment is shared.
  const railRoute = (id: number, tunnelSpans?: ReadonlyArray<readonly [number, number]>) => {
    const pts: number[] = [];
    for (let k = 0; k < 7; k++) pts.push(170 + k * 0.5, -60 + k * 0.25);
    return {
      id,
      medium: 'rail' as const,
      surface: null,
      cellPath: new Uint32Array([0, 1]),
      coordinates: new Float32Array(pts),
      fromSettlementId: 0,
      toSettlementId: 1,
      traffic: { trade: 3, administrative: 2, pilgrimage: 0, military: 0 },
      pinned: false,
      ...(tunnelSpans ? { tunnelSpans } : {}),
    };
  };
  const world = generateWorld({ worldSeed: 55, targetCellCount: 1600, polityCount: 4, settlementCount: 20 });
  const featuresOf = (id: number, route: ReturnType<typeof railRoute>) => {
    const w = { ...world, routes: [...world.routes, route] };
    return buildWorldGeoJsonSources(w).rails.features.filter((f) => f.id === id);
  };
  const coordsOf = (f: GeoJSON.Feature) => (f.geometry as GeoJSON.LineString).coordinates;
  const pt = (k: number) => [Math.fround(170 + k * 0.5), Math.fround(-60 + k * 0.25)];

  it('draws a route without tunnel spans as one open feature, exactly as before', () => {
    for (const spans of [undefined, []] as const) {
      const feats = featuresOf(9101, railRoute(9101, spans));
      expect(feats).toHaveLength(1);
      expect(feats[0]!.properties).toEqual({ category: 5, scalarA: 5, scalarB: 0 });
      expect(coordsOf(feats[0]!)).toEqual([0, 1, 2, 3, 4, 5, 6].map(pt));
    }
  });

  it('marks exactly the spanned stretch as tunnel, with a portal at each end, and the rest as open', () => {
    const feats = featuresOf(9102, railRoute(9102, [[2, 4]]));
    expect(feats.map((f) => f.properties)).toEqual([
      { category: 5, scalarA: 5, scalarB: 0 },
      { category: 5, scalarA: 5, scalarB: 1, tunnel: 1, portalStart: 1, portalEnd: 1 },
      { category: 5, scalarA: 5, scalarB: 0 },
    ]);
    expect(feats.map(coordsOf)).toEqual([
      [0, 1, 2].map(pt),
      [2, 3, 4].map(pt),
      [4, 5, 6].map(pt),
    ]);
  });

  it('handles tunnels that start at the first point or end at the last, and several spans', () => {
    const feats = featuresOf(9103, railRoute(9103, [[0, 1], [3, 4], [5, 6]]));
    expect(feats.map((f) => [f.properties?.tunnel ?? 0, coordsOf(f)])).toEqual([
      [1, [0, 1].map(pt)],
      [0, [1, 2, 3].map(pt)],
      [1, [3, 4].map(pt)],
      [0, [4, 5].map(pt)],
      [1, [5, 6].map(pt)],
    ]);
  });

  it('carries tunnel and portal flags into the rail line buffer: scalarB = 1 + portalStart + 2 * portalEnd', () => {
    const v = extrudeVtLines([
      {
        type: 2,
        id: 7,
        tags: { category: 5, scalarA: 5, scalarB: 1, tunnel: 1, portalStart: 1, portalEnd: 1, mapbox_clip_start: 0, mapbox_clip_end: 1 },
        geometry: [[[0, 0], [100, 0], [300, 0]]],
      },
      {
        // Clipped at a tile edge at its start: that end is not a portal.
        type: 2,
        id: 8,
        tags: { category: 5, scalarA: 5, scalarB: 1, tunnel: 1, portalStart: 1, portalEnd: 1, mapbox_clip_start: 0.4, mapbox_clip_end: 1 },
        geometry: [[[0, 10], [50, 10]]],
      },
      {
        type: 2,
        id: 9,
        tags: { category: 5, scalarA: 5, scalarB: 0, mapbox_clip_start: 0, mapbox_clip_end: 1 },
        geometry: [[[0, 20], [50, 20]]],
      },
    ]).vertices;
    const at = (vertex: number, field: number) => v[vertex * 10 + field];
    // Tunnel feature 7: both portals -> scalarB 4; scalarA per vertex is the distance left to the end.
    expect([0, 1, 2, 3, 4, 5].map((i) => at(i, 9))).toEqual([4, 4, 4, 4, 4, 4]);
    expect([0, 1, 2, 3, 4, 5].map((i) => at(i, 8))).toEqual([300, 300, 200, 200, 0, 0]);
    // Feature 8: start clipped away, end is the portal -> 1 + 0 + 2.
    expect(at(6, 9)).toBe(3);
    expect(at(6, 8)).toBe(50);
    // Open rail is untouched.
    expect([10, 11].map((i) => at(i, 9))).toEqual([0, 0]);
    expect([10, 11].map((i) => at(i, 8))).toEqual([5, 5]);
  });
});
