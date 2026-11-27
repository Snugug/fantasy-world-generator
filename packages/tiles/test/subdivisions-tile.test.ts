import { describe, expect, it } from 'vitest';
import { lonLatToMercatorNormalized } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  SpatialQueryEngine,
  TilePipeline,
  buildMunicipalityOverlaySources,
  buildProvinceOverlaySources,
  buildVoronoiTopology,
  buildWorldGeoJsonSources,
} from '../src/index.js';

function tileCoordForLonLat(lon: number, lat: number, z: number): { z: number; x: number; y: number } {
  const [nx, ny] = lonLatToMercatorNormalized(lon, lat);
  const dim = 1 << z;
  return {
    z,
    x: Math.max(0, Math.min(dim - 1, Math.floor(nx * dim))),
    y: Math.max(0, Math.min(dim - 1, Math.floor(ny * dim))),
  };
}

describe('provinces & municipalities zero-cold-load tiles and hit-testing', () => {
  const world = generateWorld(
    { worldSeed: 2026, template: 'continents', targetCellCount: 5000 },
    { stopBeforeTransport: true },
  );

  it('emits zero province or municipality sources on cold-load buildWorldGeoJsonSources', () => {
    const sources = buildWorldGeoJsonSources(world);
    expect(sources['provinces']).toBeUndefined();
    expect(sources['province-borders']).toBeUndefined();
    expect(sources['province-labels']).toBeUndefined();
    expect(sources['municipalities']).toBeUndefined();
    expect(sources['municipality-borders']).toBeUndefined();
    expect(sources['municipality-labels']).toBeUndefined();
  });

  it('builds province & municipality polygons, strictly internal borders, and interior labels, matching shared VoronoiTopology', () => {
    const sharedTopo = buildVoronoiTopology(world);
    const provA = buildProvinceOverlaySources(world);
    const provB = buildProvinceOverlaySources(world, sharedTopo);
    expect(provB).toEqual(provA);

    expect(provA.polygons.features.length).toBeGreaterThan(0);
    expect(provA.labels.features.length).toBe(world.provinces.length);
    for (const f of provA.polygons.features) {
      const props = f.properties as Record<string, number>;
      expect(props.category).toBeGreaterThan(0);
      expect(props.scalarA).toBeGreaterThanOrEqual(0);
      expect(props.scalarA).toBeLessThan(6);
      expect(props.scalarB).toBeGreaterThan(0);
    }
    for (const f of provA.labels.features) {
      const props = f.properties as Record<string, unknown>;
      expect(props.category).toBe(6);
      expect(props.minZoom).toBe(4);
      expect(typeof props.name).toBe('string');
      expect((props.name as string).length).toBeGreaterThan(0);
    }

    const muniA = buildMunicipalityOverlaySources(world);
    const muniB = buildMunicipalityOverlaySources(world, sharedTopo);
    expect(muniB).toEqual(muniA);

    expect(muniA.polygons.features.length).toBeGreaterThan(0);
    expect(muniA.labels.features.length).toBe(world.municipalities.length);
    for (const f of muniA.labels.features) {
      const props = f.properties as Record<string, unknown>;
      expect(props.category).toBe(7);
      expect(props.minZoom).toBe(6);
    }
  });

  it('compiles lazy province & municipality bundles on demand and covers uppercase province glyphs in SDF atlas', () => {
    const pipeline = new TilePipeline(world);
    for (const prov of world.provinces) {
      for (const ch of prov.name.toUpperCase()) {
        expect(pipeline.glyphAtlas.glyphs[ch]).toBeDefined();
      }
    }
    for (const muni of world.municipalities) {
      for (const ch of muni.name) {
        expect(pipeline.glyphAtlas.glyphs[ch]).toBeDefined();
      }
    }

    const cap = world.settlements.find((s) => s.administrativeTier === 'capital')!;
    const coordZ6 = tileCoordForLonLat(cap.lon, cap.lat, 6);

    const coldTile = pipeline.getTile(coordZ6).payload;
    expect(coldTile.polygons['provinces']).toBeUndefined();
    expect(coldTile.lines['province-borders']).toBeUndefined();
    expect(coldTile.symbols['province-labels']).toBeUndefined();
    expect(coldTile.polygons['municipalities']).toBeUndefined();

    const provSources = buildProvinceOverlaySources(world);
    pipeline.setProvincesSources(provSources);
    const provPatch = pipeline.compileProvincesTile(coordZ6);
    expect(provPatch.polygons['provinces']).toBeDefined();
    expect(provPatch.polygons['provinces']!.indices.length).toBeGreaterThan(0);
    expect(provPatch.lines['province-borders']).toBeDefined();
    expect(provPatch.symbols['province-labels']).toBeDefined();
    expect(provPatch.transferables.length).toBeGreaterThan(0);

    const muniSources = buildMunicipalityOverlaySources(world);
    pipeline.setMunicipalitiesSources(muniSources);
    const muniPatch = pipeline.compileMunicipalitiesTile(coordZ6);
    expect(muniPatch.polygons['municipalities']).toBeDefined();
    expect(muniPatch.polygons['municipalities']!.indices.length).toBeGreaterThan(0);
    expect(muniPatch.lines['municipality-borders']).toBeDefined();
    expect(muniPatch.symbols['municipality-labels']).toBeDefined();

    // Subsequent full getTile includes active lazy layers
    const hotTile = pipeline.getTile(coordZ6).payload;
    expect(hotTile.polygons['provinces']!.indices.length).toBeGreaterThan(0);
    expect(hotTile.polygons['municipalities']!.indices.length).toBeGreaterThan(0);
  });

  it('resolves province and municipality in SpatialQueryEngine for settlements and dry ground, and null for ocean/unclaimed', () => {
    const spatial = new SpatialQueryEngine(world);
    const cap = world.settlements.find((s) => s.administrativeTier === 'capital')!;
    const hitCap = spatial.queryFeaturesAt(cap.lon, cap.lat, 6);
    expect(hitCap.settlement?.id).toBe(cap.id);
    expect(hitCap.province?.id).toBe(cap.provinceId);
    expect(hitCap.municipality?.id).toBe(cap.municipalityId);

    // Dry open ground far from settlements
    let dryCell = -1;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if (
        world.cells.elevationMeters[c]! >= 0 &&
        world.cells.waterbodyId[c] === -1 &&
        world.cells.provinceId[c]! > 0 &&
        !world.settlements.some((s) => s.cellId === c)
      ) {
        dryCell = c;
        break;
      }
    }
    expect(dryCell).toBeGreaterThanOrEqual(0);
    const hitGround = spatial.queryFeaturesAt(
      world.mesh.cellLon[dryCell]!,
      world.mesh.cellLat[dryCell]!,
      10,
    );
    expect(hitGround.province?.id).toBe(world.cells.provinceId[dryCell]);
    expect(hitGround.municipality?.id).toBe(world.cells.municipalityId[dryCell]);

    // Out-of-bounds ocean returns null
    const hitOob = spatial.queryFeaturesAt(
      world.meta.bounds.minLon - 5,
      world.meta.bounds.minLat - 5,
      4,
    );
    expect(hitOob.province).toBeNull();
    expect(hitOob.municipality).toBeNull();
  });
});
