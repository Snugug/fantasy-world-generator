import { describe, expect, it } from 'vitest';
import {
  createPrng,
  deriveSeed,
  EARTH_RADIUS_METERS,
  haversineMeters,
  lonLatToTileLocal,
  lonLatToTileXY,
  offsetLonLatMeters,
  tileXYToBounds,
} from '../src/index.js';

describe('scoped PRNG', () => {
  it('produces identical sequences for identical seeds and isolated streams per scope', () => {
    const s1 = deriveSeed(12345, 'stage:elevation');
    const s2 = deriveSeed(12345, 'stage:elevation');
    const sOther = deriveSeed(12345, 'settlement:waterdeep');

    expect(s1).toBe(s2);
    expect(s1).not.toBe(sOther);

    const a = createPrng(s1);
    const b = createPrng(s2);
    const seqA = Array.from({ length: 8 }, () => a.next());
    const seqB = Array.from({ length: 8 }, () => b.next());
    expect(seqA).toEqual(seqB);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('supports deterministic range, int, and pick helpers', () => {
    const prng = createPrng(deriveSeed(99, 'helpers'));
    for (let i = 0; i < 20; i++) {
      const r = prng.range(-5, 10);
      expect(r).toBeGreaterThanOrEqual(-5);
      expect(r).toBeLessThan(10);

      const n = prng.int(3, 7);
      expect(Number.isInteger(n)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(7);
    }

    const items = ['north', 'south', 'east', 'west'] as const;
    expect(items).toContain(prng.pick(items));
    expect(() => prng.pick([])).toThrow('Cannot pick from an empty array');
  });
});

describe('spherical geography & z/x/y tile math', () => {
  it('computes accurate meter offsets and haversine distances', () => {
    const [lon2, lat2] = offsetLonLatMeters(10, 45, 1000, 0, EARTH_RADIUS_METERS);
    const dist = haversineMeters(10, 45, lon2, lat2, EARTH_RADIUS_METERS);
    expect(dist).toBeCloseTo(1000, 0);

    const [lonDefault, latDefault] = offsetLonLatMeters(10, 45, 0, 500);
    expect(haversineMeters(10, 45, lonDefault, latDefault)).toBeCloseTo(500, 0);
  });

  it('roundtrips lon/lat through z/x/y tiles and 0..4096 local coordinates up to z20', () => {
    const lon = -3.7038;
    const lat = 40.4168;
    for (const z of [0, 4, 12, 18, 20]) {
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

      expect(lonLatToTileLocal(lon, lat, tile)).toEqual([lx, ly]);
    }
  });
});
