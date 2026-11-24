import { describe, expect, it } from 'vitest';
import {
  EARTH_RADIUS_METERS,
  localMetersToLonLat,
  type RealizedSettlementGeometry,
  type Settlement,
  type WorldState,
} from '@fantasy-maps/core';
import {
  computePolityGeoSummaries,
  extractCityA11yDetails,
} from '../src/lib/map-a11y/worker-helpers.js';

describe('map-a11y worker helpers', () => {
  it('computes polity geographic bounds and anchor from land cells with capital fallback', () => {
    const state = {
      meta: { bounds: { minLon: -10, minLat: 30, maxLon: 10, maxLat: 50 } },
      polities: [
        { id: 1, name: 'Valtoria', capitalSettlementId: 101 },
        { id: 2, name: 'Isles', capitalSettlementId: 102 },
      ],
      settlements: [
        { id: 101, name: 'Valenhold', lon: 2, lat: 41 },
        { id: 102, name: 'Saltport', lon: -5, lat: 36 },
      ],
      mesh: {
        cellCount: 4,
        cellLon: new Float32Array([0, 4, 2, 8]),
        cellLat: new Float32Array([40, 44, 42, 48]),
      },
      cells: {
        elevationMeters: new Float32Array([100, 120, 150, -50]),
        polityId: new Uint16Array([1, 1, 1, 1]),
      },
    } as unknown as WorldState;

    const geo = computePolityGeoSummaries(state);
    expect(geo[1]).toBeDefined();
    expect(geo[1]!.bounds).toEqual({ minLon: 0, minLat: 40, maxLon: 4, maxLat: 44 });
    expect(geo[1]!.anchorLon).toBeCloseTo(2, 4);
    expect(geo[1]!.anchorLat).toBeCloseTo(42, 4);

    // Polity 2 has no land cells in mock -> falls back to capital coordinates
    expect(geo[2]).toBeDefined();
    expect(geo[2]!.anchorLon).toBe(-5);
    expect(geo[2]!.anchorLat).toBe(36);
    expect(geo[2]!.bounds.minLon).toBeLessThan(-5);
    expect(geo[2]!.bounds.maxLon).toBeGreaterThan(-5);
  });

  it('extracts street-level wards and landmarks with geographic coordinates', () => {
    const settlement = {
      id: 7,
      name: 'Highbridge',
      lon: 10.0,
      lat: 45.0,
    } as unknown as Settlement;

    const geom = {
      wards: [
        {
          wardId: 'w-1',
          name: 'Market Quarter',
          landUse: 'commercial',
          centroid: [250, -120] as [number, number],
        },
      ],
      landmarks: [
        {
          id: 1,
          institutionId: 'inst-1',
          wardId: 'w-1',
          kind: 'palace',
          localizedLabel: 'Sun Palace',
          scale: 'monumental',
          centroid: [-180, 300] as [number, number],
        },
      ],
    } as unknown as RealizedSettlementGeometry;

    const details = extractCityA11yDetails(settlement, geom, EARTH_RADIUS_METERS);
    expect(details.wards).toHaveLength(1);
    expect(details.wards[0]!.name).toBe('Market Quarter');
    const [expectedWardLon, expectedWardLat] = localMetersToLonLat(
      10,
      45,
      250,
      -120,
      EARTH_RADIUS_METERS,
    );
    expect(details.wards[0]!.lon).toBeCloseTo(expectedWardLon, 6);
    expect(details.wards[0]!.lat).toBeCloseTo(expectedWardLat, 6);

    expect(details.landmarks).toHaveLength(1);
    expect(details.landmarks[0]!.localizedLabel).toBe('Sun Palace');
    const [expectedLmLon, expectedLmLat] = localMetersToLonLat(
      10,
      45,
      -180,
      300,
      EARTH_RADIUS_METERS,
    );
    expect(details.landmarks[0]!.lon).toBeCloseTo(expectedLmLon, 6);
    expect(details.landmarks[0]!.lat).toBeCloseTo(expectedLmLat, 6);
  });
});
