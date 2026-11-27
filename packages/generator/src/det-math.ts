/**
 * Engine-independent elementary functions.
 *
 * JavaScript engines agree exactly on `+ - * /` and `Math.sqrt` (IEEE-754 requires correct
 * rounding), but `Math.sin`, `Math.exp`, `Math.log`, `Math.atan2` and friends are only required to
 * be "implementation-approximated", and Chrome and Node differ in their last digits. The routes and
 * economy stage turns those differences into different yes/no decisions, so it uses these instead.
 *
 * Each function is built only from `+ - * /`, `Math.sqrt`, `Math.abs`, `Math.round`, comparisons,
 * constants and exact bit manipulation of doubles, so the result is the same double on every
 * IEEE-754 engine. The algorithms and coefficients follow FreeBSD's msun (fdlibm); accuracy is about
 * one ulp, which is plenty: sameness across engines is the point, not the last bit of accuracy.
 *
 * Internal to the generator; not exported from the package.
 */

const PI = 3.141592653589793;
const PI_LO = 1.2246467991473532e-16;
const PI_2 = 1.5707963267948966;

// ---------------------------------------------------------------------------------------------
// Exact bit access to doubles (byte order fixed explicitly, so it does not depend on the platform).

const scratch = new DataView(new ArrayBuffer(8));

function highWord(x: number): number {
  scratch.setFloat64(0, x);
  return scratch.getInt32(0);
}

function fromWords(hi: number, lo: number): number {
  scratch.setInt32(0, hi);
  scratch.setInt32(4, lo);
  return scratch.getFloat64(0);
}

/** 2^k for an integer -1022 <= k <= 1023, exactly. */
function pow2(k: number): number {
  return fromWords((k + 1023) << 20, 0);
}

/** x * 2^k for an integer k, exactly (as long as the result is representable). */
function scaleByPow2(x: number, k: number): number {
  if (k > 1023) return x * pow2(1023) * pow2(k - 1023);
  if (k < -1022) return x * pow2(-1022) * pow2(k + 1022);
  return x * pow2(k);
}

// ---------------------------------------------------------------------------------------------
// sin / cos

// Cody-Waite split of pi/2: the first two parts have 33 significant bits, so n * part is exact for
// |n| < 2^20 (|x| below about 1.6e6); beyond that the reduction loses accuracy but stays exact
// arithmetic, so it is still the same on every engine.
const INV_PIO2 = 6.36619772367581382433e-1;
const PIO2_1 = 1.57079632673412561417;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_2T = 2.02226624879595063154e-21;

const S1 = -1.66666666666666324348e-1;
const S2 = 8.33333333332248946124e-3;
const S3 = -1.98412698298579493134e-4;
const S4 = 2.75573137070700676789e-6;
const S5 = -2.50507602534068634195e-8;
const S6 = 1.58969099521155010221e-10;

const C1 = 4.16666666666666019037e-2;
const C2 = -1.38888888888741095749e-3;
const C3 = 2.48015872894767294178e-5;
const C4 = -2.75573143513906633035e-7;
const C5 = 2.08757232129817482790e-9;
const C6 = -1.13596475577881948265e-11;

/** sin on [-pi/4, pi/4]. */
function kernelSin(x: number): number {
  const z = x * x;
  const v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x + v * (S1 + z * r);
}

/** cos on [-pi/4, pi/4]. */
function kernelCos(x: number): number {
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  const hz = 0.5 * z;
  const w = 1 - hz;
  return w + (1 - w - hz + z * r);
}

/** Reduces x to r in [-pi/4, pi/4] (about) with x = r + n * pi/2; returns n mod 4 in `quadrant`. */
let quadrant = 0;
function reduce(x: number): number {
  if (Math.abs(x) <= 0.7853981633974483) {
    quadrant = 0;
    return x;
  }
  const n = Math.round(x * INV_PIO2);
  const r = x - n * PIO2_1 - n * PIO2_2 - n * PIO2_2T;
  quadrant = ((n % 4) + 4) % 4;
  return r;
}

export function detSin(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  if (Math.abs(x) < 7.450580596923828e-9) return x; // |x| < 2^-27: sin x = x (keeps -0)
  const r = reduce(x);
  switch (quadrant) {
    case 0:
      return kernelSin(r);
    case 1:
      return kernelCos(r);
    case 2:
      return -kernelSin(r);
    default:
      return -kernelCos(r);
  }
}

export function detCos(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  const r = reduce(x);
  switch (quadrant) {
    case 0:
      return kernelCos(r);
    case 1:
      return -kernelSin(r);
    case 2:
      return -kernelCos(r);
    default:
      return kernelSin(r);
  }
}

// ---------------------------------------------------------------------------------------------
// atan / atan2 / asin / acos

const ATAN_HI = [
  4.63647609000806093515e-1, 7.85398163397448278999e-1, 9.82793723247329054082e-1,
  1.57079632679489655800,
];
const ATAN_LO = [
  2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17,
  6.12323399573676603587e-17,
];
const AT0 = 3.33333333333329318027e-1;
const AT1 = -1.99999999998764832476e-1;
const AT2 = 1.42857142725034663711e-1;
const AT3 = -1.11111104054623557880e-1;
const AT4 = 9.09088713343650656196e-2;
const AT5 = -7.69187620504482999495e-2;
const AT6 = 6.66107313738753120669e-2;
const AT7 = -5.83357013379057348645e-2;
const AT8 = 4.97687799461593236017e-2;
const AT9 = -3.65315727442169155270e-2;
const AT10 = 1.62858201153657823623e-2;

export function detAtan(x: number): number {
  if (Number.isNaN(x)) return NaN;
  const negative = x < 0;
  let a = Math.abs(x);
  if (a >= 7.378697629483821e19) {
    // |x| >= 2^66: atan(x) is pi/2 to double precision.
    return negative ? -(ATAN_HI[3]! + ATAN_LO[3]!) : ATAN_HI[3]! + ATAN_LO[3]!;
  }
  let id: number;
  if (a < 0.4375) {
    if (a < 3.725290298461914e-9) return x; // |x| < 2^-28
    id = -1;
  } else if (a < 1.1875) {
    if (a < 0.6875) {
      id = 0;
      a = (2 * a - 1) / (2 + a);
    } else {
      id = 1;
      a = (a - 1) / (a + 1);
    }
  } else if (a < 2.4375) {
    id = 2;
    a = (a - 1.5) / (1 + 1.5 * a);
  } else {
    id = 3;
    a = -1 / a;
  }
  const z = a * a;
  const w = z * z;
  const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
  const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
  if (id < 0) {
    const r = a - a * (s1 + s2);
    return negative ? -r : r;
  }
  const r = ATAN_HI[id]! - (a * (s1 + s2) - ATAN_LO[id]! - a);
  return negative ? -r : r;
}

/** True for -0 and every negative number. */
function signBit(x: number): boolean {
  return x < 0 || (x === 0 && 1 / x < 0);
}

export function detAtan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  const yNeg = signBit(y);
  if (y === 0) {
    if (!signBit(x)) return y; // +-0 with x >= +0
    return yNeg ? -PI : PI;
  }
  if (x === 0) return yNeg ? -PI_2 : PI_2;
  if (x === Infinity) {
    if (Math.abs(y) === Infinity) return yNeg ? -PI / 4 : PI / 4;
    return yNeg ? -0 : 0;
  }
  if (x === -Infinity) {
    if (Math.abs(y) === Infinity) return yNeg ? (-3 * PI) / 4 : (3 * PI) / 4;
    return yNeg ? -PI : PI;
  }
  if (Math.abs(y) === Infinity) return yNeg ? -PI_2 : PI_2;

  const ratio = Math.abs(y / x);
  let z: number;
  if (ratio === Infinity || ratio > 1.152921504606847e18) {
    z = PI_2 + 0.5 * PI_LO; // |y/x| > 2^60
  } else if (x < 0 && ratio < 8.673617379884035e-19) {
    z = 0; // |y/x| < 2^-60 with x < 0
  } else {
    z = detAtan(ratio);
  }
  if (x > 0) return yNeg ? -z : z;
  const r = PI - (z - PI_LO);
  return yNeg ? -r : r;
}

export function detAsin(x: number): number {
  if (Number.isNaN(x) || x > 1 || x < -1) return NaN;
  if (x === 1) return PI_2;
  if (x === -1) return -PI_2;
  if (Math.abs(x) < 3.725290298461914e-9) return x;
  return detAtan2(x, Math.sqrt((1 - x) * (1 + x)));
}

export function detAcos(x: number): number {
  if (Number.isNaN(x) || x > 1 || x < -1) return NaN;
  if (x === 1) return 0;
  if (x === -1) return PI;
  return detAtan2(Math.sqrt((1 - x) * (1 + x)), x);
}

// ---------------------------------------------------------------------------------------------
// exp / log / log1p

const LN2_HI = 6.93147180369123816490e-1;
const LN2_LO = 1.90821492927058770002e-10;
const INV_LN2 = 1.44269504088896338700;

const P1 = 1.66666666666666019037e-1;
const P2 = -2.77777777770155933842e-3;
const P3 = 6.61375632143793436117e-5;
const P4 = -1.65339022054652515390e-6;
const P5 = 4.13813679705723846039e-8;

export function detExp(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x > 709.782712893384) return Infinity;
  if (x < -745.1332191019412) return 0;
  if (Math.abs(x) < 3.725290298461914e-9) return 1 + x;
  const k = Math.round(x * INV_LN2);
  const hi = x - k * LN2_HI;
  const lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - (lo - (r * c) / (2 - c) - hi);
  return scaleByPow2(y, k);
}

const LG1 = 6.666666666666735130e-1;
const LG2 = 3.999999999940941908e-1;
const LG3 = 2.857142874366239149e-1;
const LG4 = 2.222219843214978396e-1;
const LG5 = 1.818357216161805012e-1;
const LG6 = 1.531383769920937332e-1;
const LG7 = 1.479819860511658591e-1;
const TWO54 = 18014398509481984;

export function detLog(x: number): number {
  if (Number.isNaN(x) || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let k = 0;
  if (x < 2.2250738585072014e-308) {
    // Subnormal: scale into the normal range first.
    x *= TWO54;
    k -= 54;
  }
  let hx = highWord(x);
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  // Normalise the mantissa m into [sqrt(2)/2, sqrt(2)).
  const i = (hx + 0x95f64) & 0x100000;
  scratch.setFloat64(0, x);
  const lo = scratch.getInt32(4);
  const m = fromWords(hx | (i ^ 0x3ff00000), lo);
  k += i >> 20;
  const f = m - 1;
  const s = f / (2 + f);
  const z = s * s;
  const w = z * z;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  const R = t2 + t1;
  const hfsq = 0.5 * f * f;
  return k * LN2_HI - (hfsq - (s * (hfsq + R) + k * LN2_LO) - f);
}

export function detLog1p(x: number): number {
  if (Number.isNaN(x) || x < -1) return NaN;
  if (x === -1) return -Infinity;
  if (x === Infinity) return Infinity;
  const u = 1 + x;
  if (u === 1) return x;
  // log(u) * x / (u - 1) cancels the rounding error of 1 + x (Goldberg).
  return (detLog(u) * x) / (u - 1);
}

/** sinh, from detExp (only the moderate arguments the generator reaches need be accurate). */
export function detSinh(x: number): number {
  if (Math.abs(x) < 1e-5) return x + (x * x * x) / 6;
  return 0.5 * (detExp(x) - detExp(-x));
}

/** Non-negative base raised to a finite real exponent via detExp/detLog (engine-independent). */
export function detPow(base: number, exp: number): number {
  if (exp === 0) return 1;
  if (base <= 0) return 0;
  if (exp === 1) return base;
  return detExp(exp * detLog(base));
}
