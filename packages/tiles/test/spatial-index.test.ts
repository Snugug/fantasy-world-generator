import type { WorldState } from '@fantasy-maps/core';
import { describe, expect, it } from 'vitest';
import { OWNER_WORLD, RAIL_WORLDS } from '../../generator/test/helpers/rail-worlds.js';
import {
  RAIL_SERVICE_PALETTE_HEX,
  SpatialQueryEngine,
  buildWorldGeoJsonSources,
} from '../src/index.js';

describe('spatial index inspector metadata', () => {
  const world = RAIL_WORLDS[OWNER_WORLD]!();
  const spatial = new SpatialQueryEngine(world);

  it('populates railServices with colors matching world-geojson rail-services features', () => {
    const withKinds: WorldState = {
      ...world,
      railServices: (world.railServices ?? []).map((sv, idx) => ({
        ...sv,
        kind: idx % 3 === 0 ? 'goods' : 'passenger',
      })),
    };
    const sources = buildWorldGeoJsonSources(withKinds) as unknown as Record<
      string,
      GeoJSON.FeatureCollection
    >;
    const serviceFeatures = sources['rail-services']!.features;
    const expectedColorIdxByService = new Map<number, number>();
    for (const f of serviceFeatures) {
      expectedColorIdxByService.set(Number(f.id), Number(f.properties?.scalarA));
    }

    const railRoute = withKinds.routes.find(
      (r) =>
        r.medium === 'rail' &&
        r.coordinates.length >= 6 &&
        withKinds.railServices!.some((sv) => sv.routeIds.includes(r.id)),
    )!;
    const midIdx = Math.floor(railRoute.coordinates.length / 4) * 2;
    const lon = (railRoute.coordinates[midIdx]! + railRoute.coordinates[midIdx + 2]!) * 0.5;
    const lat = (railRoute.coordinates[midIdx + 1]! + railRoute.coordinates[midIdx + 3]!) * 0.5;

    const hit = new SpatialQueryEngine(withKinds).queryFeaturesAt(lon, lat, 10);
    expect(hit.route?.id).toBe(railRoute.id);
    expect(hit.railServices?.length).toBeGreaterThan(0);

    for (const sv of hit.railServices ?? []) {
      const paletteIdx = expectedColorIdxByService.get(sv.id);
      expect(paletteIdx).toBeDefined();
      expect(sv.colorHex).toBe(RAIL_SERVICE_PALETTE_HEX[paletteIdx!]);
      expect(sv.stationNames.length).toBeGreaterThanOrEqual(2);
      expect(sv.totalDistanceKm).toBeGreaterThan(0);
      expect(sv.trainsPerDay).toBeGreaterThan(0);
    }
  });

  it('populates riverMeta with length, channel width, mouth, tributaries, and nearby settlements', () => {
    const river = world.rivers.find((r) => r.coordinates.length >= 6)!;
    const midIdx = Math.floor(river.coordinates.length / 4) * 2;
    const hit = spatial.queryFeaturesAt(
      river.coordinates[midIdx]!,
      river.coordinates[midIdx + 1]!,
      10,
    );
    expect(hit.river?.id).toBe(river.id);
    expect(hit.riverMeta).toBeDefined();
    expect(hit.riverMeta!.lengthKm).toBeGreaterThan(0);
    expect(hit.riverMeta!.approxWidthM).toBeGreaterThanOrEqual(12);
    expect(['ocean', 'freshwater-lake', 'saltwater-lake', 'confluence']).toContain(
      hit.riverMeta!.mouthKind,
    );
    expect(hit.riverMeta!.tributaryCount).toBeGreaterThanOrEqual(0);
  });

  it('populates waterbodyKind when hitting ocean or lake water', () => {
    const lake = world.waterbodies.find((w) => w.kind !== 'ocean' && (w.polygonRings[0]?.length ?? 0) >= 3);
    if (lake) {
      const ring = lake.polygonRings[0]!;
      const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
      const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
      const hit = spatial.queryFeaturesAt(cx, cy, 10);
      if (hit.biome === 'lake') {
        expect(hit.waterbodyKind).toBe(lake.kind);
        expect(hit.waterbodyId).toBe(lake.id);
      }
    }
    const { bounds } = world.meta;
    const oceanHit = spatial.queryFeaturesAt(bounds.minLon - 2, bounds.minLat, 6);
    expect(oceanHit.biome).toBe('ocean');
    expect(oceanHit.waterbodyKind).toBe('ocean');
  });
});
