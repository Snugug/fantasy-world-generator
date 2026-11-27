import { describe, expect, it } from 'vitest';
import { generateWorld } from '@fantasy-maps/generator';
import {
  SpatialQueryEngine,
  TilePipeline,
  buildLanguageGeoJsonSource,
  buildWorldGeoJsonSources,
} from '../src/index.js';

describe('Languages zero-cold-load tile pipeline & spatial hit-test', () => {
  const state = generateWorld({
    worldSeed: 2026,
    targetCellCount: 4_000,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('adds zero language work to default buildWorldGeoJsonSources and cold-load TilePipeline.getTile', () => {
    const sources = buildWorldGeoJsonSources(state);
    expect('languages' in sources).toBe(false);

    const pipeline = new TilePipeline(state, undefined, undefined, { precomputedSources: sources });
    const { payload } = pipeline.getTile({ z: 2, x: 2, y: 1 });
    expect(payload.polygons.languages).toBeUndefined();
  });

  it('compiles valid language polygon buffers lazily on setLanguagesSource + compileLanguagesTile', () => {
    const langSource = buildLanguageGeoJsonSource(state);
    expect(langSource.features.length).toBeGreaterThan(0);

    const pipeline = new TilePipeline(state);
    pipeline.setLanguagesSource(langSource);

    const centerLon = (state.meta.bounds.minLon + state.meta.bounds.maxLon) * 0.5;
    const centerLat = (state.meta.bounds.minLat + state.meta.bounds.maxLat) * 0.5;
    const z = 4;
    const n = 1 << z;
    const x = Math.floor(((centerLon + 180) / 360) * n);
    const latRad = (centerLat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    const coord = { z, x, y };

    const { buffer } = pipeline.compileLanguagesTile(coord);
    expect(buffer.indices.length).toBeGreaterThan(0);
    expect(buffer.vertices.length % 6).toBe(0);
    for (let i = 0; i < buffer.vertices.length; i += 6) {
      const w0 = buffer.vertices[i + 3]!;
      const w1 = buffer.vertices[i + 4]!;
      const w2 = buffer.vertices[i + 5]!;
      expect(Number.isFinite(buffer.vertices[i]!)).toBe(true);
      expect(Number.isFinite(buffer.vertices[i + 1]!)).toBe(true);
      expect(Number.isInteger(w0) && w0 >= 0 && w0 <= 0xaaaaa).toBe(true);
      expect(Number.isInteger(w1) && w1 >= 0 && w1 <= 0xaaaaa).toBe(true);
      expect(Number.isInteger(w2) && w2 >= 0 && w2 <= 0xaaaaaa).toBe(true);
      expect(w0 + w1 + w2).toBeGreaterThan(0);
    }

    const { payload } = pipeline.getTile(coord);
    expect(payload.polygons.languages).toBeDefined();
    expect(payload.polygons.languages!.indices.length).toBe(buffer.indices.length);
  });

  it('resolves settlement, open-ground, and out-of-bounds languages in SpatialQueryEngine', () => {
    const engine = new SpatialQueryEngine(state);
    const s = state.settlements[0]!;
    const hit = engine.queryFeaturesAt(s.lon, s.lat, 8);
    expect(hit.languages.length).toBeGreaterThanOrEqual(1);

    const sorted = Object.entries(s.languageShares).sort((a, b) => b[1] - a[1]);
    expect(hit.languages[0]!.language.id).toBe(Number(sorted[0]![0]));
    const sum = hit.languages.reduce((acc, e) => acc + e.share, 0);
    expect(sum).toBeCloseTo(1.0, 2);

    // Dry-land open-ground hit away from the settlement
    const dryCell = Array.from({ length: state.mesh.cellCount }, (_, c) => c).find(
      (c) =>
        state.cells.elevationMeters[c]! >= 0 &&
        state.cells.waterbodyId[c] === -1 &&
        c !== s.cellId,
    )!;
    const hitGround = engine.queryFeaturesAt(
      state.mesh.cellLon[dryCell]!,
      state.mesh.cellLat[dryCell]!,
      4,
    );
    expect(hitGround.languages.length).toBeGreaterThanOrEqual(1);

    const oob = engine.queryFeaturesAt(179.9, -85, 2);
    expect(oob.languages).toEqual([]);
  });
});
