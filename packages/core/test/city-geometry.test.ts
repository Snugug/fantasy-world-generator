import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  ARCHITECTURAL_STYLES,
  CITY_MAX_QUANTIZED,
  CITY_METER_SCALE,
  computeQuantizedBoundsMeters,
  decodeMeterPolyline,
  decodeMeterRing,
  dequantizeCityMeters,
  encodeMeterPolyline,
  encodeMeterRing,
  localMetersToLonLat,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  pointInQuantizedRing,
  quantizeCityMeters,
  resolveInstitutionLabel,
  type InstitutionKind,
  type InstitutionScale,
} from '../src/index.js';

const ALL_INSTITUTION_KINDS: readonly InstitutionKind[] = [
  'palace',
  'parliament',
  'town-hall',
  'chancellery',
  'courthouse',
  'treasury',
  'mint',
  'embassy',
  'prison',
  'granary',
  'park',
  'garden',
  'plaza',
  'racecourse',
  'arena',
  'theater',
  'bathhouse',
  'waterworks',
  'guardhouse',
  'barracks',
  'armory',
  'naval-yard',
  'citadel',
  'shrine',
  'temple',
  'monastery',
  'necropolis',
  'school',
  'scriptorium',
  'library',
  'archive',
  'academy',
  'university',
  'observatory',
  'arcane-spire',
  'market',
  'guildhall',
  'bank',
  'customs-house',
  'warehouse',
  'caravanserai',
  'harbor',
  'tavern',
  'inn',
  'manufactory',
  'rail-station',
  'skyport',
  'teleportation-circle',
];

const ALL_SCALES: readonly InstitutionScale[] = ['minor', 'standard', 'major', 'monumental'];

describe('City Geometry Quantization & Tangent-Plane Seam', () => {
  it('quantizes and dequantizes meters within <= 0.125 m and clamps to Int16 bounds', () => {
    expect(CITY_METER_SCALE).toBe(4);
    expect(CITY_MAX_QUANTIZED).toBe(32767);

    for (let m = -8000; m <= 8000; m += 137.37) {
      const q = quantizeCityMeters(m);
      const back = dequantizeCityMeters(q);
      expect(Math.abs(back - m)).toBeLessThanOrEqual(0.125 + 1e-9);
    }

    expect(quantizeCityMeters(-0.01)).toBe(0);
    expect(Object.is(quantizeCityMeters(-0.01), -0)).toBe(false);
    expect(quantizeCityMeters(20_000)).toBe(32767);
    expect(quantizeCityMeters(-20_000)).toBe(-32767);
  });

  it('round-trips tangent-plane meters <-> (lon, lat) within < 0.05 m across latitudes', () => {
    for (const lat of [0, 41, 62, -33]) {
      const originLon = 12.45;
      for (const [dx, dy] of [
        [0, 0],
        [450.5, -310.25],
        [-1250, 980.75],
        [2400, 1800],
      ] as const) {
        const [lon, resLat] = localMetersToLonLat(originLon, lat, dx, dy);
        const [rx, ry] = lonLatToLocalMeters(originLon, lat, lon, resLat);
        expect(Math.hypot(rx - dx, ry - dy)).toBeLessThan(0.05);
      }
    }
  });

  it('encodes/decodes rings & polylines, computes meter bounds, and tests polygons with holes', () => {
    const outer = encodeMeterRing([
      [-100, -100],
      [100, -100],
      [100, 100],
      [-100, 100],
    ]);
    const hole = encodeMeterRing([
      [-30, -30],
      [-30, 30],
      [30, 30],
      [30, -30],
    ]);
    expect(decodeMeterRing(outer)).toEqual([
      [-100, -100],
      [100, -100],
      [100, 100],
      [-100, 100],
    ]);

    const line = encodeMeterPolyline([
      [0, 0],
      [50.25, -20.5],
    ]);
    expect(decodeMeterPolyline(line)).toEqual([
      [0, 0],
      [50.25, -20.5],
    ]);

    expect(computeQuantizedBoundsMeters(outer)).toEqual([-100, -100, 100, 100]);
    expect(pointInQuantizedRing(0, 0, outer)).toBe(true);
    expect(pointInQuantizedPolygon(60, 0, outer, [hole])).toBe(true);
    expect(pointInQuantizedPolygon(0, 0, outer, [hole])).toBe(false);
    expect(pointInQuantizedPolygon(150, 0, outer, [hole])).toBe(false);
  });

  it('covers every non-ASCII character from resolveInstitutionLabel across all 27 styles and 48 kinds', () => {
    const extra = new Set(Array.from(ARCHITECTURAL_LABEL_EXTRA_CHARS));
    const missing = new Set<string>();
    for (const style of ARCHITECTURAL_STYLES) {
      for (const kind of ALL_INSTITUTION_KINDS) {
        for (const scale of ALL_SCALES) {
          const label = resolveInstitutionLabel(kind, style, scale);
          for (const ch of label) {
            const code = ch.codePointAt(0)!;
            if ((code < 0x20 || code > 0x7e) && !extra.has(ch)) {
              missing.add(`${ch} (${label})`);
            }
          }
        }
      }
    }
    expect([...missing]).toEqual([]);
  });
});
