import { describe, expect, it } from 'vitest';
import {
  computeRiverHalfWidthM,
  computeRiverWidthMeters,
  getRiverPeakWidthMeters,
  getRiverVertexWidthMeters,
  MAX_FLUVIAL_RIVER_WIDTH_METERS,
  MIN_RIVER_WIDTH_METERS,
} from '../src/index.js';

describe('calibrated river hydraulic width', () => {
  it('scales smoothly with Q^0.50 and respects clamp bounds', () => {
    const tiny = computeRiverWidthMeters(0.01);
    const brook = computeRiverWidthMeters(12);
    const regional = computeRiverWidthMeters(70);
    const trunk = computeRiverWidthMeters(260);
    const huge = computeRiverWidthMeters(5000);

    expect(tiny).toBeGreaterThanOrEqual(MIN_RIVER_WIDTH_METERS);
    // Moody & Troutman calibration: Q_mean = Q * 3.35, W = 7.2 * sqrt(Q_mean) ≈ 13.18 * sqrt(Q)
    expect(brook).toBeGreaterThan(35);
    expect(brook).toBeLessThan(65);
    expect(regional).toBeGreaterThan(95);
    expect(regional).toBeLessThan(135);
    expect(trunk).toBeGreaterThan(190);
    expect(trunk).toBeLessThan(245);
    expect(huge).toBe(MAX_FLUVIAL_RIVER_WIDTH_METERS);
    expect(computeRiverHalfWidthM(100)).toBeCloseTo(computeRiverWidthMeters(100) * 0.5, 6);
  });

  it('scales with mapWidthKm areaFactor clamped to [0.25, 2.25]', () => {
    const small = computeRiverWidthMeters(100, { mapWidthKm: 800 });
    const std = computeRiverWidthMeters(100, { mapWidthKm: 3200 });
    const big = computeRiverWidthMeters(100, { mapWidthKm: 6400 });
    expect(small).toBeCloseTo(std * 0.5, 2);
    expect(big).toBeCloseTo(std * 1.5, 2);
  });

  it('prefers widthMetersAtVertex and falls back to discharge', () => {
    const withWidths = {
      dischargeAtVertex: new Float32Array([10, 50, 200]),
      widthMetersAtVertex: new Float32Array([14, 145, 520]),
    };
    expect(getRiverVertexWidthMeters(withWidths, 0)).toBe(14);
    expect(getRiverPeakWidthMeters(withWidths)).toBe(520);

    const legacy = {
      dischargeAtVertex: new Float32Array([10, 50, 200]),
    };
    expect(getRiverPeakWidthMeters(legacy)).toBeCloseTo(computeRiverWidthMeters(200), 4);
  });
});
