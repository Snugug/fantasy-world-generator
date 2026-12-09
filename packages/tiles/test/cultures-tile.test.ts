import { describe, expect, it } from 'vitest';
import { ARCHITECTURAL_STYLES, lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld, releaseWorld, synthesizeSettlementGeometry } from '@fantasy-maps/worldgen';
import {
  SpatialQueryEngine,
  TilePipeline,
  buildCultureGeoJsonSource,
  buildWorldGeoJsonSources,
} from '../src/index.js';

describe('lazy Cultures overlay, spatial hit-testing, and palimpsest city tile packing', () => {
  const world = generateWorld({
    worldSeed: 2026,
    targetCellCount: 2_600,
    polityCount: 6,
    settlementCount: 40,
    transportTech: { rail: false, airship: false, teleportation: false },
  });

  it('omits cultures from cold-load buildWorldGeoJsonSources and compiles lazily on demand', () => {
    const cold = buildWorldGeoJsonSources(world);
    expect((cold as Record<string, unknown>)['cultures']).toBeUndefined();

    const cultureSource = buildCultureGeoJsonSource(world);
    expect(cultureSource.features.length).toBeGreaterThan(0);
    for (const f of cultureSource.features) {
      const p = f.properties as Record<string, number>;
      expect(typeof p.category).toBe('number');
      expect(typeof p.scalarA).toBe('number');
      expect(typeof p.scalarB).toBe('number');
      expect((p.category ?? 0) + (p.scalarA ?? 0) + (p.scalarB ?? 0)).toBeGreaterThan(0);
    }

    const pipeline = new TilePipeline(world, undefined, undefined, { precomputedSources: cold });
    const coord = { z: 2, x: 2, y: 1 };
    const before = pipeline.getTile(coord);
    expect(before.payload.polygons['cultures']).toBeUndefined();

    pipeline.setCulturesSource(cultureSource);
    const patched = pipeline.compileCulturesTile(coord);
    expect(patched.buffer.vertices).toBeInstanceOf(Float32Array);

    const after = pipeline.getTile(coord);
    expect(after.payload.polygons['cultures']).toBeDefined();
  });

  it('returns sorted living cultures, substrateCulture, ward tags, and empty ocean defaults from SpatialQueryEngine', () => {
    const engine = new SpatialQueryEngine(world, (st, s) => synthesizeSettlementGeometry(st, s));

    // Settlement hit
    const s = world.settlements[0]!;
    const hitS = engine.queryFeaturesAt(s.lon, s.lat, 12);
    expect(hitS.settlement?.id).toBe(s.id);
    expect(hitS.cultures.length).toBeGreaterThanOrEqual(1);
    const sum = hitS.cultures.reduce((acc, e) => acc + e.share, 0);
    expect(Math.abs(sum - 1)).toBeLessThan(0.01);

    // Open-ground substrate cell hit
    let subCell = -1;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (
        world.cells.elevationMeters[c]! >= 0 &&
        world.cells.waterbodyId[c] === -1 &&
        world.cells.substrateCultureId[c]! > 0 &&
        world.cells.substrateStrength[c]! > 0
      ) {
        subCell = c;
        break;
      }
    }
    expect(subCell).toBeGreaterThanOrEqual(0);
    const hitSub = engine.queryFeaturesAt(
      world.mesh.cellLon[subCell]!,
      world.mesh.cellLat[subCell]!,
      6,
    );
    expect(hitSub.cultures.length).toBeGreaterThanOrEqual(1);
    if (hitSub.biome !== 'ocean' && hitSub.biome !== 'lake') {
      expect(hitSub.substrateCulture).not.toBeNull();
      expect(hitSub.substrateCulture!.strength).toBeGreaterThan(0);
    }

    // Out-of-bounds ocean early return
    const hitOcean = engine.queryFeaturesAt(
      world.meta.bounds.minLon - 5,
      world.meta.bounds.minLat - 5,
      4,
    );
    expect(hitOcean.biome).toBe('ocean');
    expect(hitOcean.culture).toBeNull();
    expect(hitOcean.cultures).toEqual([]);
    expect(hitOcean.substrateCulture).toBeNull();
  });

  it('packs distinct per-feature styleIndex values into compiled city tile polygon buffers for palimpsest cities', () => {
    const target = world.settlements.find((s) => s.population >= 2500) ?? world.settlements[0]!;
    const origArch = target.architecture;
    const origWall = target.physicalForm.wallTopology;
    const origGeom = target.realizedGeometry;
    const origWards = target.wards.map((w) => ({ ...w }));

    target.architecture = {
      primaryStyle: 'islamic-persianate',
      substrateStyle: 'greco-roman',
      layeringMode: 'conquest-overlay',
    };
    target.physicalForm.wallTopology = 'concentric-rings';
    target.realizedGeometry = null;
    if (target.wards.length >= 2) {
      target.wards[0]!.enclosureRank = 3;
      target.wards[1]!.enclosureRank = 2;
      target.wards[1]!.cultureTag = 'old-town';
      target.wards[target.wards.length - 1]!.enclosureRank = 0;
    }

    try {
      releaseWorld(world);
      const geom = synthesizeSettlementGeometry(world, target);
      const pipeline = new TilePipeline(world, undefined, () => geom);
      const coord = lonLatToTileXY(target.lon, target.lat, 12);
      const compiled = pipeline.getTile(coord).payload;
      const bldgVerts = compiled.polygons['city-buildings']?.vertices;
      expect(bldgVerts && bldgVerts.length > 0).toBe(true);
      // Polygon vertex layout: [x, y, id, category, scalarA, scalarB] (stride 6)
      const seenCategories = new Set<number>();
      for (let i = 3; i < bldgVerts!.length; i += 6) {
        seenCategories.add(Math.round(bldgVerts![i]!));
      }
      expect(seenCategories.has(ARCHITECTURAL_STYLES.indexOf('greco-roman'))).toBe(true);
      expect(seenCategories.has(ARCHITECTURAL_STYLES.indexOf('islamic-persianate'))).toBe(true);
    } finally {
      target.architecture = origArch;
      target.physicalForm.wallTopology = origWall;
      target.realizedGeometry = origGeom;
      target.wards = origWards;
      releaseWorld(world);
    }
  });
});
