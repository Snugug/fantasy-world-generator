import { describe, expect, it } from 'vitest';
import {
  detAcos,
  detAsin,
  detAtan,
  detAtan2,
  detCos,
  detExp,
  detLog,
  detLog1p,
  detSin,
  detSinh,
} from '../src/det-math.js';

/** Relative error to 1e-12, absolute to 1e-12 near zero (where relative error is meaningless). */
function expectClose(actual: number, expected: number, label: string): void {
  if (Number.isNaN(expected)) {
    if (!Number.isNaN(actual)) expect.fail(`${label}: expected NaN, got ${actual}`);
    return;
  }
  if (!Number.isFinite(expected)) {
    if (actual !== expected) expect.fail(`${label}: expected ${expected}, got ${actual}`);
    return;
  }
  const diff = Math.abs(actual - expected);
  const scale = Math.max(1, Math.abs(expected));
  if (!(diff / scale <= 1e-12)) {
    expect.fail(`${label}: |${actual} - ${expected}| / ${scale} = ${diff / scale} > 1e-12`);
  }
  const absExp = Math.abs(expected);
  if (absExp >= 1e-300) {
    const relTol = absExp < 1e-9 ? 1e-9 : 1e-12;
    if (!(diff / absExp <= relTol)) {
      expect.fail(`${label} (relative): ${diff / absExp} > ${relTol}`);
    }
  }
}

/** Deterministic spread of inputs: a fixed LCG mapped onto [lo, hi]. */
function spread(lo: number, hi: number, count: number, seed = 12345): number[] {
  const out: number[] = [];
  let s = seed >>> 0;
  for (let i = 0; i < count; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out.push(lo + ((hi - lo) * s) / 4294967296);
  }
  return out;
}

/** Log-uniform positive spread over [10^lo, 10^hi]. */
function logSpread(lo: number, hi: number, count: number): number[] {
  return spread(lo, hi, count, 777).map((e) => 10 ** e);
}

describe('det-math', () => {
  it('sin and cos match Math over a wide spread, large arguments included', () => {
    const xs = [
      ...spread(-10, 10, 20000),
      ...spread(-1000, 1000, 5000, 9),
      ...spread(-1e5, 1e5, 2000, 99),
      0,
      -0,
      Math.PI / 4,
      Math.PI / 2,
      Math.PI,
      2 * Math.PI,
      -Math.PI / 2,
      1e-10,
      -1e-300,
    ];
    for (const x of xs) {
      if (!(Math.abs(detSin(x) - Math.sin(x)) <= 1e-12)) expect.fail(`sin ${x}`);
      if (!(Math.abs(detCos(x) - Math.cos(x)) <= 1e-12)) expect.fail(`cos ${x}`);
    }
    expect(detSin(0)).toBe(0);
    expect(Object.is(detSin(-0), -0)).toBe(true);
    expect(detCos(0)).toBe(1);
    expect(detSin(Infinity)).toBeNaN();
    expect(detCos(NaN)).toBeNaN();
  });

  it('sin and cos are accurate to 1e-12 relative where the value is not near zero', () => {
    let checked = 0;
    for (const x of spread(-50, 50, 20000, 4)) {
      if (Math.abs(Math.sin(x)) > 1e-3) {
        expectClose(detSin(x), Math.sin(x), `sin ${x}`);
        checked++;
      }
      if (Math.abs(Math.cos(x)) > 1e-3) {
        expectClose(detCos(x), Math.cos(x), `cos ${x}`);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(10000);
  });

  it('atan matches Math over the whole line', () => {
    const xs = [...spread(-5, 5, 20000), ...logSpread(-20, 25, 5000), ...logSpread(-20, 25, 2000).map((v) => -v)];
    for (const x of xs) expectClose(detAtan(x), Math.atan(x), `atan ${x}`);
    expect(detAtan(Infinity)).toBe(Math.atan(Infinity));
    expect(detAtan(-Infinity)).toBe(Math.atan(-Infinity));
    expect(detAtan(0)).toBe(0);
    expect(Object.is(detAtan(-0), -0)).toBe(true);
  });

  it('atan2 matches Math in all four quadrants, on the axes and for zeros and infinities', () => {
    const ys = spread(-100, 100, 4000, 3);
    const xs = spread(-100, 100, 4000, 5);
    for (let i = 0; i < ys.length; i++) expectClose(detAtan2(ys[i]!, xs[i]!), Math.atan2(ys[i]!, xs[i]!), `atan2 ${ys[i]},${xs[i]}`);
    for (const [y, x] of [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
      [1e-300, 1],
      [1e-300, -1],
      [1, 1e-300],
      [-1, 1e-300],
      [1e300, 1e-300],
      [3, 0],
      [-3, 0],
      [3, -0],
      [0, 3],
      [0, -3],
      [-0, 3],
      [-0, -3],
    ] as const) {
      expectClose(detAtan2(y, x), Math.atan2(y, x), `atan2 ${y},${x}`);
    }
    const exact: Array<[number, number]> = [
      [0, 0],
      [-0, 0],
      [0, -0],
      [-0, -0],
      [Infinity, Infinity],
      [Infinity, -Infinity],
      [-Infinity, Infinity],
      [-Infinity, -Infinity],
      [Infinity, 1],
      [-Infinity, -1],
      [1, Infinity],
      [-1, Infinity],
      [1, -Infinity],
      [-1, -Infinity],
    ];
    for (const [y, x] of exact) expect(detAtan2(y, x), `atan2 ${y},${x}`).toBe(Math.atan2(y, x));
    expect(detAtan2(NaN, 1)).toBeNaN();
    expect(detAtan2(1, NaN)).toBeNaN();
  });

  it('asin and acos match Math on [-1, 1], ends included', () => {
    const xs = [...spread(-1, 1, 20000), ...logSpread(-20, 0, 2000).map((v) => 1 - v), 1, -1, 0, -0, 0.5, -0.5];
    for (const x of xs) {
      if (x < -1 || x > 1) continue;
      expectClose(detAsin(x), Math.asin(x), `asin ${x}`);
      expectClose(detAcos(x), Math.acos(x), `acos ${x}`);
    }
    expect(detAsin(1)).toBe(Math.PI / 2);
    expect(detAsin(-1)).toBe(-Math.PI / 2);
    expect(detAcos(1)).toBe(0);
    expect(detAcos(-1)).toBe(Math.PI);
    expect(Object.is(detAsin(-0), -0)).toBe(true);
    expect(detAsin(1.0000001)).toBeNaN();
    expect(detAcos(-2)).toBeNaN();
  });

  it('exp matches Math from underflow to overflow', () => {
    const xs = [...spread(-50, 50, 20000), ...spread(-740, 709, 5000, 8), 0, -0, 1e-12, -1e-12, 1, -1];
    for (const x of xs) {
      const e = Math.exp(x);
      if (e < 2.2250738585072014e-308) continue;
      expectClose(detExp(x), e, `exp ${x}`);
    }
    expect(detExp(0)).toBe(1);
    expect(detExp(800)).toBe(Infinity);
    expect(detExp(-800)).toBe(0);
    expect(detExp(-Infinity)).toBe(0);
    expect(detExp(Infinity)).toBe(Infinity);
    expect(detExp(NaN)).toBeNaN();
  });

  it('log matches Math over the positive doubles, subnormals included', () => {
    const xs = [...logSpread(-300, 300, 20000), ...spread(0.5, 2, 20000, 6), 1, 2, 10, Math.E, 5e-324, 1e-310, 1.7976931348623157e308];
    for (const x of xs) expectClose(detLog(x), Math.log(x), `log ${x}`);
    expect(detLog(1)).toBe(0);
    expect(detLog(0)).toBe(-Infinity);
    expect(detLog(-0)).toBe(-Infinity);
    expect(detLog(-1)).toBeNaN();
    expect(detLog(Infinity)).toBe(Infinity);
  });

  it('log1p matches Math, tiny arguments and -1 included', () => {
    const xs = [...logSpread(-20, 10, 10000), ...logSpread(-20, -0.0001, 5000).map((v) => -v), ...spread(-0.99, 5, 5000, 2), 0, -0, 1e-300];
    for (const x of xs) expectClose(detLog1p(x), Math.log1p(x), `log1p ${x}`);
    expect(detLog1p(0)).toBe(0);
    expect(detLog1p(-1)).toBe(-Infinity);
    expect(detLog1p(-2)).toBeNaN();
    expect(detLog1p(Infinity)).toBe(Infinity);
  });

  it('sinh matches Math on the Mercator range', () => {
    let n = 0;
    for (const x of [...spread(-4, 4, 10000), 0, 1e-8, -1e-8]) {
      expectClose(detSinh(x), Math.sinh(x), `sinh ${x}`);
      n++;
    }
    expect(n).toBeGreaterThan(10000);
  });
});

describe('det-geo (shadows of the core geo helpers)', () => {
  it('match core haversine, offset and Mercator conversions to 1e-12 relative', async () => {
    const core = await import('@fantasy-maps/core');
    const geo = await import('../src/det-geo.js');
    const lons = spread(-170, 170, 3000, 21);
    const lats = spread(-80, 80, 3000, 22);
    const R = 6_371_008.8;
    for (let i = 1; i < lons.length; i++) {
      const [lo1, la1, lo2, la2] = [lons[i - 1]!, lats[i - 1]!, lons[i]!, lats[i]!];
      expectClose(geo.haversineMeters(lo1, la1, lo2, la2, R) / R, core.haversineMeters(lo1, la1, lo2, la2, R) / R, `hav ${i}`);
      const lo3 = lo1 + 0.01;
      const la3 = la1 - 0.007;
      expectClose(geo.haversineMeters(lo1, la1, lo3, la3, R), core.haversineMeters(lo1, la1, lo3, la3, R), `hav short ${i}`);
      const a = geo.offsetLonLatMeters(lo1, la1, 1500, -800, R);
      const b = core.offsetLonLatMeters(lo1, la1, 1500, -800, R);
      expectClose(a[0], b[0], `offset lon ${i}`);
      expectClose(a[1], b[1], `offset lat ${i}`);
      const m = geo.lonLatToMercatorNormalized(lo1, la1);
      const n = core.lonLatToMercatorNormalized(lo1, la1);
      expectClose(m[0], n[0], `merc x ${i}`);
      expectClose(m[1], n[1], `merc y ${i}`);
      const back = geo.mercatorNormalizedToLonLat(m[0], m[1]);
      const backCore = core.mercatorNormalizedToLonLat(n[0], n[1]);
      expectClose(back[0], backCore[0], `inv lon ${i}`);
      expectClose(back[1], backCore[1], `inv lat ${i}`);
    }
    expect(geo.haversineMeters(10, 20, 10, 20, R)).toBe(0);
  });
});
