import { describe, expect, it } from 'vitest';
import { lonLatToTileXY, type WorldState } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import {
  buildFaultLinesGeoJsonSource,
  buildSeismicZonesGeoJsonSource,
  buildVolcanoesGeoJsonSource,
  SpatialQueryEngine,
  TilePipeline,
  VOLCANO_ACTIVE_CHAR,
  VOLCANO_DORMANT_CHAR,
} from '../src/index.js';

function makeTectonicWorld(seed = 2026): WorldState {
  return generateWorld(
    { worldSeed: seed, targetCellCount: 2500, template: 'continents', polityCount: 4, settlementCount: 16 },
    { stopBeforeTransport: true },
  );
}

function makeNonTectonicWorld(seed = 2026): WorldState {
  return generateWorld(
    { worldSeed: seed, targetCellCount: 2000, template: 'mediterranean', polityCount: 4, settlementCount: 16 },
    { stopBeforeTransport: true },
  );
}

describe('lazy tectonic overlays and spatial hit-testing', () => {
  const tectonicWorld = makeTectonicWorld(2026);
  const nonTectonicWorld = makeNonTectonicWorld(2026);

  it('incurs 0 ms cold-load overhead for lazy seismic layers while always compiling volcanoes', () => {
    const pipeline = new TilePipeline(tectonicWorld);
    expect(pipeline.glyphAtlas.glyphs[VOLCANO_ACTIVE_CHAR]).toBeDefined();
    expect(pipeline.glyphAtlas.glyphs[VOLCANO_DORMANT_CHAR]).toBeDefined();

    const v0 = tectonicWorld.volcanoes[0]!;
    const coord = lonLatToTileXY(v0.lon, v0.lat, 4);
    const { payload } = pipeline.getTile(coord);
    expect(payload.polygons['seismic-zones']).toBeUndefined();
    expect(payload.lines['fault-lines']).toBeUndefined();
    expect(payload.symbols['volcanoes']?.indices.length).toBeGreaterThan(0);

    const nonTecPipeline = new TilePipeline(nonTectonicWorld);
    expect(nonTecPipeline.getTile(coord).payload.symbols['volcanoes']?.indices.length).toBe(0);
  });

  it('builds valid GeoJSON for volcanoes, seismic zones, and fault lines on tectonic worlds and empty on non-tectonic worlds', () => {
    const volcGeo = buildVolcanoesGeoJsonSource(tectonicWorld);
    const seisGeo = buildSeismicZonesGeoJsonSource(tectonicWorld);
    const faultGeo = buildFaultLinesGeoJsonSource(tectonicWorld);

    expect(volcGeo.features.length).toBe(tectonicWorld.volcanoes.length);
    expect(volcGeo.features.length).toBeGreaterThanOrEqual(6);
    expect(seisGeo.features.length).toBeGreaterThan(0);
    expect(faultGeo.features.length).toBeGreaterThan(0);

    expect(buildVolcanoesGeoJsonSource(nonTectonicWorld).features).toEqual([]);
    expect(buildSeismicZonesGeoJsonSource(nonTectonicWorld).features).toEqual([]);
    expect(buildFaultLinesGeoJsonSource(nonTectonicWorld).features).toEqual([]);
  });

  it('lazily enables volcanoes and seismic overlays and compiles patch + getTile buffers', () => {
    const pipeline = new TilePipeline(tectonicWorld);
    const volcGeo = buildVolcanoesGeoJsonSource(tectonicWorld);
    const seisGeo = buildSeismicZonesGeoJsonSource(tectonicWorld);
    const faultGeo = buildFaultLinesGeoJsonSource(tectonicWorld);

    pipeline.setVolcanoesSource(volcGeo);
    pipeline.setSeismicSources(seisGeo, faultGeo);

    // Pick a zoom-4 tile containing the first volcano so it contains volcanoes, faults, and seismic zones
    const v0 = tectonicWorld.volcanoes[0]!;
    const coord = lonLatToTileXY(v0.lon, v0.lat, 4);
    const volcPatch = pipeline.compileVolcanoesTile(coord);
    const seisPatch = pipeline.compileSeismicTile(coord);

    expect(volcPatch.buffer.indices.length).toBeGreaterThan(0);
    expect(seisPatch.zones.indices.length).toBeGreaterThan(0);
    expect(seisPatch.faults.indices.length).toBeGreaterThan(0);

    const { payload } = pipeline.getTile(coord);
    expect(payload.polygons['seismic-zones']?.indices.length).toBeGreaterThan(0);
    expect(payload.lines['fault-lines']?.indices.length).toBeGreaterThan(0);
    expect(payload.symbols['volcanoes']?.indices.length).toBeGreaterThan(0);
  });

  it('SpatialQueryEngine hits volcanoes near their coordinates and reports seismic hazard & plate name', () => {
    const spatial = new SpatialQueryEngine(tectonicWorld);
    const v0 = tectonicWorld.volcanoes[0]!;
    const hit = spatial.queryFeaturesAt(v0.lon, v0.lat, 6);

    expect(hit.volcano?.id).toBe(v0.id);
    expect(hit.volcano?.name).toBe(v0.name);
    expect(hit.tectonicPlateName).toBeTruthy();
    expect(hit.seismicHazard).toBeGreaterThanOrEqual(0);
    expect(['minimal', 'moderate', 'high', 'severe']).toContain(hit.seismicHazardLevel);

    const nonTecSpatial = new SpatialQueryEngine(nonTectonicWorld);
    const midLon = (nonTectonicWorld.meta.bounds.minLon + nonTectonicWorld.meta.bounds.maxLon) * 0.5;
    const midLat = (nonTectonicWorld.meta.bounds.minLat + nonTectonicWorld.meta.bounds.maxLat) * 0.5;
    const ntHit = nonTecSpatial.queryFeaturesAt(midLon, midLat, 5);
    expect(ntHit.volcano).toBeNull();
    expect(ntHit.seismicHazard).toBe(0);
    expect(ntHit.seismicHazardLevel).toBe('minimal');
    expect(ntHit.tectonicPlateName).toBeNull();
  });
});
