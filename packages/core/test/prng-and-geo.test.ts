// Expected values come from the design spec (scoped seeds, section 4) and from geometry
// (great-circle distance, Web Mercator tiles), not from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import {
  createPrng,
  deriveSeed,
  haversineMeters,
  lonLatToTileLocal,
  lonLatToTileXY,
  offsetLonLatMeters,
  tileXYToBounds,
} from '../src/index.js';

describe('scoped random numbers', () => {
  it('the same world seed and scope always give the same sequence', () => {
    const a = createPrng(deriveSeed(12345, 'stage:elevation'));
    const b = createPrng(deriveSeed(12345, 'stage:elevation'));
    const seqA = Array.from({ length: 8 }, () => a.next());
    const seqB = Array.from({ length: 8 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('two scopes under one world seed get different seeds', () => {
    expect(deriveSeed(12345, 'stage:elevation')).not.toBe(deriveSeed(12345, 'settlement:waterdeep'));
  });

  it('draws stay inside the asked range: next in [0, 1), range in [min, max), int in [min, max] whole', () => {
    const prng = createPrng(deriveSeed(99, 'helpers'));
    const unit = Array.from({ length: 20 }, () => prng.next());
    const ranged = Array.from({ length: 20 }, () => prng.range(-5, 10));
    const ints = Array.from({ length: 20 }, () => prng.int(3, 7));
    expect(unit.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(ranged.every((v) => v >= -5 && v < 10)).toBe(true);
    expect(ints.every((n) => Number.isInteger(n) && n >= 3 && n <= 7)).toBe(true);
  });

  it('picking from an empty list is an error, not an undefined value', () => {
    const prng = createPrng(deriveSeed(99, 'helpers'));
    expect(() => prng.pick([])).toThrow();
  });
});

describe('distances on the globe and map tiles', () => {
  it.each([
    ['1000 m east', 1000, 0, 1000],
    ['500 m north', 0, 500, 500],
  ])('a point moved %s is that far away along the great circle', (_label, east, north, metres) => {
    const [lon, lat] = offsetLonLatMeters(10, 45, east, north);
    expect(haversineMeters(10, 45, lon, lat)).toBeCloseTo(metres, 0);
  });

  it.each([0, 4, 12, 18, 20])('at zoom %i a point lies inside the tile it is assigned to', (z) => {
    const lon = -3.7038;
    const lat = 40.4168;
    const tile = lonLatToTileXY(lon, lat, z);
    const bounds = tileXYToBounds(tile);
    expect(lon).toBeGreaterThanOrEqual(bounds.minLon);
    expect(lon).toBeLessThanOrEqual(bounds.maxLon);
    expect(lat).toBeGreaterThanOrEqual(bounds.minLat);
    expect(lat).toBeLessThanOrEqual(bounds.maxLat);

    const [lx, ly] = lonLatToTileLocal(lon, lat, tile, 4096);
    expect(lx).toBeGreaterThanOrEqual(0);
    expect(lx).toBeLessThanOrEqual(4096);
    expect(ly).toBeGreaterThanOrEqual(0);
    expect(ly).toBeLessThanOrEqual(4096);
  });
});
