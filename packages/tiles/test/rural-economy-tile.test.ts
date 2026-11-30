import { describe, expect, it } from 'vitest';
import { lonLatToTileXY } from '@fantasy-maps/core';
import {
  generateWorld,
  synthesizeRuralSiteGeometry,
  synthesizeSettlementGeometry,
} from '@fantasy-maps/generator';
import {
  buildLandUseGeoJsonSource,
  buildRuralSitesGeoJsonSource,
  SpatialQueryEngine,
  TilePipeline,
} from '../src/index.js';

describe('Rural economy tiles and spatial hit-testing', () => {
  const world = generateWorld({
    worldSeed: 2026,
    targetCellCount: 1600,
    polityCount: 5,
    settlementCount: 30,
    transportTech: {
      rail: false,
      railMaturity: 0.75,
      railTunnels: true,
      airship: false,
      teleportation: false,
    },
  });

  it('builds dissolved land-use polygons, always-visible mines-quarries, and lazy rural-site points', () => {
    const landUse = buildLandUseGeoJsonSource(world);
    const ruralSites = buildRuralSitesGeoJsonSource(world);
    const pipeline = new TilePipeline(world);
    const minesQuarries = pipeline.geoJsonSources['mines-quarries'];

    expect(landUse.features.length).toBeGreaterThan(0);
    for (const f of landUse.features) {
      expect(f.properties?.category).toBeGreaterThanOrEqual(1);
      expect(f.properties?.category).toBeLessThanOrEqual(8);
    }

    expect(ruralSites.features.length + minesQuarries.features.length).toBe(world.ruralSites!.length);
    for (const f of [...ruralSites.features, ...minesQuarries.features]) {
      const cat = f.properties?.category as number;
      expect(cat).toBeGreaterThanOrEqual(40);
      expect(cat).toBeLessThanOrEqual(44);
      expect(typeof f.properties?.name).toBe('string');
    }
  });

  it('compiles always-visible mines-quarries, lazy land-use/rural-site tiles, and high-zoom countryside site geometry', () => {
    const pipeline = new TilePipeline(
      world,
      undefined,
      (st, s) => synthesizeSettlementGeometry(st, s),
      {
        resolveRuralSiteGeometry: (st, site) => synthesizeRuralSiteGeometry(st, site),
      },
    );

    const mineSite = world.ruralSites!.find((s) => s.category === 'mining') ?? world.ruralSites![0]!;
    const nonMineSite = world.ruralSites!.find((s) => s.category !== 'mining') ?? world.ruralSites![0]!;
    const macroCoord = lonLatToTileXY(nonMineSite.lon, nonMineSite.lat, 5);

    // Before enabling lazy land-use polygon overlay, tiles carry no land-use polygons,
    // while ALL countryside sites (mines-quarries AND rural-sites) are always compiled on base tiles!
    const beforeTile = pipeline.getTile(macroCoord).payload;
    expect(beforeTile.polygons['land-use']).toBeUndefined();
    const mineZ8Coord = lonLatToTileXY(mineSite.lon, mineSite.lat, 8);
    const mineBeforeTile = pipeline.getTile(mineZ8Coord).payload;
    expect(mineBeforeTile.symbols['mines-quarries']!.vertices.length).toBeGreaterThan(0);
    const ruralZ8Coord = lonLatToTileXY(nonMineSite.lon, nonMineSite.lat, 8);
    const ruralBeforeTile = pipeline.getTile(ruralZ8Coord).payload;
    expect(ruralBeforeTile.symbols['rural-sites']!.vertices.length).toBeGreaterThan(0);

    // After enabling lazy land-use sources, compileLandUseTile produces polygon + symbol buffers
    const landUseSrc = buildLandUseGeoJsonSource(world);
    const ruralSitesSrc = buildRuralSitesGeoJsonSource(world);
    pipeline.setLandUseSources(landUseSrc, ruralSitesSrc);

    const macroPatch = pipeline.compileLandUseTile(macroCoord);
    expect(macroPatch.landUse.vertices.length).toBeGreaterThan(0);

    const z8Patch = pipeline.compileLandUseTile(ruralZ8Coord);
    expect(z8Patch.ruralSites.vertices.length).toBeGreaterThan(0);

    // At z >= 14, countryside site renders its fields/buildings/labels into city-* GPU buffers
    const z15Coord = lonLatToTileXY(mineSite.lon, mineSite.lat, 15);
    const z15Tile = pipeline.getTile(z15Coord).payload;
    expect(z15Tile.polygons['city-ground']!.vertices.length).toBeGreaterThan(0);
    expect(z15Tile.polygons['city-buildings']!.vertices.length).toBeGreaterThan(0);
    expect(z15Tile.symbols['city-micro-labels']!.vertices.length).toBeGreaterThan(0);
  });

  it('hit-tests ruralLandUse on open ground and RuralSite + buildings at countryside coordinates', () => {
    const engine = new SpatialQueryEngine(
      world,
      (st, s) => synthesizeSettlementGeometry(st, s),
      (st, site) => synthesizeRuralSiteGeometry(st, site),
    );

    const site = world.ruralSites![0]!;
    const hitAtSite = engine.queryFeaturesAt(site.lon, site.lat, 15);
    expect(hitAtSite.ruralSite).not.toBeNull();
    expect(hitAtSite.ruralSite!.id).toBe(site.id);
    expect(hitAtSite.ruralSite!.name).toBe(site.name);

    // Find a land cell with rural land use assigned
    let farmedCell = -1;
    for (let c = 0; c < world.mesh.cellCount; c++) {
      if ((world.cells.ruralLandUse?.[c] ?? 0) > 0) {
        farmedCell = c;
        break;
      }
    }
    expect(farmedCell).toBeGreaterThanOrEqual(0);
    const hitCell = engine.queryFeaturesAt(
      world.mesh.cellLon[farmedCell]!,
      world.mesh.cellLat[farmedCell]!,
      6,
    );
    expect(hitCell.ruralLandUse).not.toBe('none');
  });
});
