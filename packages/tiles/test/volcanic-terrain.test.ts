import { describe, expect, it } from 'vitest';
import { buildVolcanoReliefField, lonLatToTileXY } from '@fantasy-maps/core';
import { generateWorld } from '@fantasy-maps/generator';
import {
  buildTerrainFieldTile,
  getCellKdIndex,
  sampleWorldTerrainAt,
  TERRAIN_TILE_INNER,
  TERRAIN_TILE_SIZE,
} from '../src/index.js';

describe('volcanic terrain surface and tiles', () => {
  const world = generateWorld({
    worldSeed: 2026,
    targetCellCount: 3000,
    template: 'continents',
    polityCount: 5,
    settlementCount: 24,
    transportTech: { rail: false },
  });

  it('samples realistic crater/caldera rim-to-center relief on generated volcanoes via sampleWorldTerrainAt', () => {
    expect(world.volcanoes.length).toBeGreaterThan(0);
    const kd = getCellKdIndex(world);
    const field = buildVolcanoReliefField(world);
    let verifiedCount = 0;

    for (let i = 0; i < world.volcanoes.length; i++) {
      const v = world.volcanoes[i]!;
      const spec = field.specs[i]!;
      const [centerElev] = sampleWorldTerrainAt(world, kd, v.lon, v.lat);
      const dLon = (spec.maxLon - spec.minLon) * 0.5;
      const dLat = (spec.maxLat - spec.minLat) * 0.5;
      const ringFrac = spec.innerRadius / spec.outerRadius;

      let maxRimElev = -Infinity;
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const [e] = sampleWorldTerrainAt(
          world,
          kd,
          v.lon + Math.cos(ang) * dLon * ringFrac * 1.05,
          v.lat + Math.sin(ang) * dLat * ringFrac * 1.05,
        );
        if (e > maxRimElev) maxRimElev = e;
      }

      // Every volcano has a measurable rim elevated above its depressed vent/caldera/trench center
      expect(maxRimElev - centerElev, `${v.name} (${v.kind})`).toBeGreaterThan(120);
      verifiedCount++;
    }
    expect(verifiedCount).toBeGreaterThanOrEqual(8);
  });

  it('keeps terrain tile border elevations strictly continuous even across tiles overlapping volcanoes', () => {
    const v = world.volcanoes[0]!;
    const t = lonLatToTileXY(v.lon, v.lat, 8);
    const left = buildTerrainFieldTile(world, t);
    const right = buildTerrainFieldTile(world, { z: t.z, x: t.x + 1, y: t.y });
    const colOf = (buf: Float32Array, col: number) =>
      Array.from({ length: TERRAIN_TILE_INNER }, (_, i) => buf[((i + 1) * TERRAIN_TILE_SIZE + col) * 4]!);
    expect(colOf(right, 0)).toEqual(colOf(left, TERRAIN_TILE_INNER).map((val) => expect.closeTo(val, 4)));
    expect(colOf(left, TERRAIN_TILE_INNER + 1)).toEqual(colOf(right, 1).map((val) => expect.closeTo(val, 4)));
  });
});
