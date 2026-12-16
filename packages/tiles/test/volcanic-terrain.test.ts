import { describe, expect, it } from 'vitest';
import { lonLatToTileXY, offsetLonLatMeters, type Volcano } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/worldgen';
import { sampleTerrainAt, TERRAIN_TILE_INNER, TERRAIN_TILE_SIZE, terrainFieldTile } from './helpers/wasm-tiles.js';

// Farthest a volcano's rim lies from its vent: a supervolcano caldera is up to 16 km across its
// floor; crater, summit-caldera and fissure-trench rims of the other kinds lie within 3 km.
const RIM_SEARCH_KM: Record<Volcano['kind'], number> = { caldera: 17, stratovolcano: 3.5, shield: 3.5, 'rift-fissure': 3.5 };
// z12 terrain texels are about 40 m across: fine enough to resolve a vent and its rim.
const SAMPLE_ZOOM = 12;

describe('volcanic terrain surface and tiles', () => {
  const world = generateWorld({
    worldSeed: 2026,
    targetCellCount: 3000,
    template: 'continents',
    polityCount: 5,
    settlementCount: 24,
    transportTech: { rail: false },
  });

  it('every generated volcano has a rim standing clearly above its vent, crater or caldera floor', () => {
    expect(world.volcanoes.length).toBeGreaterThanOrEqual(8);
    const radius = world.meta.planetRadiusMeters;
    const failures: string[] = [];
    for (const v of world.volcanoes) {
      const [centerElev] = sampleTerrainAt(world, v.lon, v.lat, SAMPLE_ZOOM);
      let rimElev = -Infinity;
      const maxM = RIM_SEARCH_KM[v.kind] * 1000;
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        for (let m = 100; m <= maxM; m += 100) {
          const [lon, lat] = offsetLonLatMeters(v.lon, v.lat, Math.cos(ang) * m, Math.sin(ang) * m, radius);
          rimElev = Math.max(rimElev, sampleTerrainAt(world, lon, lat, SAMPLE_ZOOM)[0]);
        }
      }
      if (!(rimElev - centerElev > 120)) failures.push(`${v.name} (${v.kind}): rim ${rimElev}, floor ${centerElev}`);
    }
    expect(failures).toEqual([]);
  });

  it('keeps terrain tile border elevations strictly continuous even across tiles overlapping volcanoes', () => {
    const v = world.volcanoes[0]!;
    const t = lonLatToTileXY(v.lon, v.lat, 8);
    const left = terrainFieldTile(world, t);
    const right = terrainFieldTile(world, { z: t.z, x: t.x + 1, y: t.y });
    const colOf = (buf: Float32Array, col: number) =>
      Array.from({ length: TERRAIN_TILE_INNER }, (_, i) => buf[((i + 1) * TERRAIN_TILE_SIZE + col) * 4]!);
    expect(colOf(right, 0)).toEqual(colOf(left, TERRAIN_TILE_INNER).map((val) => expect.closeTo(val, 4)));
    expect(colOf(left, TERRAIN_TILE_INNER + 1)).toEqual(colOf(right, 1).map((val) => expect.closeTo(val, 4)));
  });
});
