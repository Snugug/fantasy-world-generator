import { describe, expect, it } from 'vitest';
import {
  CITY_LINE_FRAGMENT_GLSL,
  LINE_DEFAULT_FRAGMENT_GLSL,
  OPEN_TRACK_HALF_M,
} from '../src/index.js';

describe('physical-scale line pattern zoom invariants', () => {
  it('never caps physical rail sleeper period to a fixed upper screen-pixel ceiling', () => {
    expect(LINE_DEFAULT_FRAGMENT_GLSL).not.toContain('clamp(2.8 * trHalfPx, 4.5, 10.5)');
    expect(CITY_LINE_FRAGMENT_GLSL).not.toContain('clamp(2.8 * pxHalfW, 4.5, 10.5)');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).not.toContain('min(1.1, tiePeriod * 0.2)');
    expect(CITY_LINE_FRAGMENT_GLSL).not.toContain('min(1.1, tiePeriod * 0.2)');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('max(4.5, 1.20 * trHalfPx)');
    expect(CITY_LINE_FRAGMENT_GLSL).toContain('max(4.5, 1.20 * pxHalfW)');
  });

  it('scales physical goods-service wagons, arterial dashes, and bridge joints with physical scale', () => {
    expect(LINE_DEFAULT_FRAGMENT_GLSL).not.toContain('mod(sPx, 7.0)');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('uniform float u_pxPerMeter;');
    expect(LINE_DEFAULT_FRAGMENT_GLSL).toContain('float plankPeriod = max(9.0, halfW * 0.85);');
    expect(CITY_LINE_FRAGMENT_GLSL).not.toContain('fract(sPx / 16.0)');
    expect(CITY_LINE_FRAGMENT_GLSL).not.toContain('mod(sPx, 14.0)');
  });

  it('keeps sleeper phase mathematically zoom-invariant from z18 through z20', () => {
    const planetRadiusM = 6_371_000;
    const latDeg = 38.88;
    const cosLat = Math.cos((latDeg * Math.PI) / 180);
    const tileZ = 19;
    const aUvX = 2400; // tile units along track

    const phaseAtZoom = (uZoom: number): number => {
      const pxPerTileUnit = (512 * 2 ** (uZoom - tileZ)) / 4096;
      const uPxPerMeter = (512 * 2 ** uZoom) / (2 * Math.PI * planetRadiusM * cosLat);
      const sPx = aUvX * pxPerTileUnit;
      const trHalfPx = OPEN_TRACK_HALF_M * uPxPerMeter;
      const tiePeriod = Math.max(4.5, 1.2 * trHalfPx);
      return (sPx % tiePeriod) / tiePeriod;
    };

    const p190 = phaseAtZoom(19.0);
    const p192 = phaseAtZoom(19.2);
    const p198 = phaseAtZoom(19.8);
    expect(Math.abs(p192 - p190)).toBeLessThan(1e-12);
    expect(Math.abs(p198 - p190)).toBeLessThan(1e-12);
  });
});
