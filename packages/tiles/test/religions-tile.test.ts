import { describe, expect, it } from 'vitest';
import { generateWorld } from '@fantasy-maps/generator';
import {
  SpatialQueryEngine,
  TilePipeline,
  buildReligionGeoJsonSource,
  buildWorldGeoJsonSources,
} from '../src/index.js';

describe('Religions zero-cold-load tile pipeline & spatial hit-test', () => {
  const state = generateWorld({
    worldSeed: 2026,
    targetCellCount: 4_000,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('adds zero religion work to default buildWorldGeoJsonSources and cold-load TilePipeline.getTile', () => {
    const sources = buildWorldGeoJsonSources(state);
    expect('religions' in sources).toBe(false);

    const pipeline = new TilePipeline(state, undefined, undefined, { precomputedSources: sources });
    const { payload } = pipeline.getTile({ z: 2, x: 2, y: 1 });
    expect(payload.polygons.religions).toBeUndefined();
  });

  it('compiles valid religion polygon buffers lazily on setReligionsSource + compileReligionsTile', () => {
    const relSource = buildReligionGeoJsonSource(state);
    expect(relSource.features.length).toBeGreaterThan(0);

    const pipeline = new TilePipeline(state);
    pipeline.setReligionsSource(relSource);

    // Pick a tile covering the world center
    const centerLon = (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
    const centerLat = (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
    const z = 4;
    const n = 1 << z;
    const x = Math.floor(((centerLon + 180) / 360) * n);
    const latRad = (centerLat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    const coord = { z, x, y };

    const { buffer } = pipeline.compileReligionsTile(coord);
    expect(buffer.indices.length).toBeGreaterThan(0);
    expect(buffer.vertices.length % 6).toBe(0);
    for (let i = 0; i < buffer.vertices.length; i += 6) {
      const w0 = buffer.vertices[i + 3]!;
      const w1 = buffer.vertices[i + 4]!;
      const w2 = buffer.vertices[i + 5]!;
      expect(Number.isFinite(buffer.vertices[i]!)).toBe(true);
      expect(Number.isFinite(buffer.vertices[i + 1]!)).toBe(true);
      // 16 palette slots x 4-bit weights (0..10) packed across 20 + 20 + 24 exact float32 bits
      expect(Number.isInteger(w0) && w0 >= 0 && w0 <= 0xaaaaa).toBe(true);
      expect(Number.isInteger(w1) && w1 >= 0 && w1 <= 0xaaaaa).toBe(true);
      expect(Number.isInteger(w2) && w2 >= 0 && w2 <= 0xaaaaaa).toBe(true);
      expect(w0 + w1 + w2).toBeGreaterThan(0);
    }

    // Subsequent getTile calls also include polygons.religions
    const { payload } = pipeline.getTile(coord);
    expect(payload.polygons.religions).toBeDefined();
    expect(payload.polygons.religions!.indices.length).toBe(buffer.indices.length);
  });

  it('resolves unbounded settlement and open-ground religions in SpatialQueryEngine', () => {
    const engine = new SpatialQueryEngine(state);
    const s = state.settlements[0]!;
    const hit = engine.queryFeaturesAt(s.lon, s.lat, 8);
    expect(hit.religion).not.toBeNull();
    expect(hit.religions.length).toBeGreaterThanOrEqual(1);

    const sorted = Object.entries(s.religionShares).sort((a, b) => b[1] - a[1]);
    expect(hit.religion!.id).toBe(Number(sorted[0]![0]));
    expect(hit.religions[0]!.religion.id).toBe(Number(sorted[0]![0]));
    if (sorted.length >= 2 && sorted[1]![1] >= 0.1) {
      expect(hit.secondaryReligion?.religion.id).toBe(Number(sorted[1]![0]));
    }

    // Out-of-bounds query returns null/empty religions cleanly
    const oob = engine.queryFeaturesAt(179.9, -85, 2);
    expect(oob.religion).toBeNull();
    expect(oob.secondaryReligion).toBeNull();
    expect(oob.religions).toEqual([]);
  });
});
