// Expected values come from the city tile design spec (section 1.2: city shapes are stored in
// metres from the settlement centre, in steps of 0.25 m, clamped to 16-bit integers) and from
// plain geometry, not from the code. If one fails, fix the code.
import { describe, expect, it } from 'vitest';
import {
  ARCHITECTURAL_LABEL_EXTRA_CHARS,
  ARCHITECTURAL_STYLES,
  dequantizeCityMeters,
  localMetersToLonLat,
  lonLatToLocalMeters,
  pointInQuantizedPolygon,
  quantizeCityMeters,
  resolveInstitutionLabel,
  type InstitutionKind,
  type InstitutionScale,
} from '../src/index.js';

// Written as a record so an editor's type check flags a kind that is added to core but not
// listed here. Core has no runtime list of kinds to import.
const INSTITUTION_KINDS: Record<InstitutionKind, true> = {
  palace: true,
  parliament: true,
  'town-hall': true,
  chancellery: true,
  courthouse: true,
  treasury: true,
  mint: true,
  embassy: true,
  prison: true,
  granary: true,
  park: true,
  garden: true,
  plaza: true,
  racecourse: true,
  arena: true,
  theater: true,
  bathhouse: true,
  waterworks: true,
  guardhouse: true,
  barracks: true,
  armory: true,
  'naval-yard': true,
  citadel: true,
  shrine: true,
  temple: true,
  monastery: true,
  necropolis: true,
  school: true,
  scriptorium: true,
  library: true,
  archive: true,
  academy: true,
  university: true,
  observatory: true,
  'arcane-spire': true,
  market: true,
  guildhall: true,
  bank: true,
  'customs-house': true,
  warehouse: true,
  caravanserai: true,
  harbor: true,
  tavern: true,
  inn: true,
  manufactory: true,
  mill: true,
  bakery: true,
  brewery: true,
  distillery: true,
  smithy: true,
  tannery: true,
  kiln: true,
  carpenter: true,
  tailor: true,
  jeweler: true,
  'general-store': true,
  glassworks: true,
  stonemason: true,
  'paper-mill': true,
  'rail-station': true,
  skyport: true,
  'teleportation-circle': true,
};
const ALL_INSTITUTION_KINDS = Object.keys(INSTITUTION_KINDS) as InstitutionKind[];
const ALL_SCALES: readonly InstitutionScale[] = ['minor', 'standard', 'major', 'monumental'];

const SQUARE: Array<[number, number]> = [
  [-100, -100],
  [100, -100],
  [100, 100],
  [-100, 100],
];
const SQUARE_HOLE: Array<[number, number]> = [
  [-30, -30],
  [-30, 30],
  [30, 30],
  [30, -30],
];

/** A shape as the generator stores it: whole quarter metres in a 16-bit array. */
const storedMetres = (quarterMetres: number[]) => Int16Array.from(quarterMetres);
const storedRing = (ring: Array<[number, number]>) => storedMetres(ring.flat().map((m) => m * 4));

describe('city shapes stored as quarter-metre integers', () => {
  it('a stored distance reads back within half a step (0.125 m) of the original', () => {
    const errors: number[] = [];
    for (let m = -8000; m <= 8000; m += 137.37) {
      errors.push(Math.abs(dequantizeCityMeters(quantizeCityMeters(m)) - m));
    }
    expect(Math.max(...errors)).toBeLessThanOrEqual(0.125 + 1e-9);
  });

  it.each([
    ['east of', 20_000, 32767],
    ['west of', -20_000, -32767],
  ])('a point far %s the storable span is clamped to the 16-bit limit', (_side, metres, stored) => {
    expect(quantizeCityMeters(metres)).toBe(stored);
  });

  // Shapes are stored by the Rust generator (claims in
  // packages/worldgen/crate/worldgen/tests/world_settings_claims.rs); the map reads them back here.
  it('stored quarter-metre integers read back as exact metres', () => {
    expect(Array.from(storedMetres([0, 0, 201, -82]), dequantizeCityMeters)).toEqual([0, 0, 50.25, -20.5]);
  });

  it.each([
    ['between the outer ring and the hole', 60, 0, true],
    ['inside the hole', 0, 0, false],
    ['outside the outer ring', 150, 0, false],
  ])('a point %s of a courtyard shape is inside: %s', (_where, x, y, inside) => {
    const outer = storedRing(SQUARE);
    const hole = storedRing(SQUARE_HOLE);
    expect(pointInQuantizedPolygon(x, y, outer, [hole])).toBe(inside);
  });
});

describe('metres from a settlement centre and longitude/latitude', () => {
  it.each([0, 41, 62, -33])(
    'at latitude %i an offset in metres converted to lon/lat and back moves less than 5 cm',
    (lat) => {
      const originLon = 12.45;
      const offsets: Array<[number, number]> = [
        [0, 0],
        [450.5, -310.25],
        [-1250, 980.75],
        [2400, 1800],
      ];
      const drift = offsets.map(([dx, dy]) => {
        const [lon, resLat] = localMetersToLonLat(originLon, lat, dx, dy);
        const [rx, ry] = lonLatToLocalMeters(originLon, lat, lon, resLat);
        return Math.hypot(rx - dx, ry - dy);
      });
      expect(Math.max(...drift)).toBeLessThan(0.05);
    },
  );
});

describe('label glyph coverage', () => {
  it('every non-ASCII character in any institution label, for any style and size, is in the extra glyph set', () => {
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
