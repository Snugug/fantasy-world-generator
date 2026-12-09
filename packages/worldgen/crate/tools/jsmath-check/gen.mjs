// Generates reproducible test vectors: node gen.mjs <outdir> [N]
// Each file v_<fn>.bin is a flat Float64Array of records [args..., expected].
import fs from 'node:fs';

const dir = process.argv[2];
const N = Number(process.argv[3] ?? 1_000_000);
fs.mkdirSync(dir, { recursive: true });

// xoshiro128** with fixed seed
let s0 = 0x9e3779b9 | 0, s1 = 0x243f6a88 | 0, s2 = 0xb7e15162 | 0, s3 = 0x13198a2e | 0;
function u32() {
  const r = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
  const t = s1 << 9;
  s2 ^= s0; s3 ^= s1; s1 ^= s2; s0 ^= s3; s2 ^= t; s3 = rotl(s3, 11);
  return r;
}
function rotl(x, k) { return (x << k) | (x >>> (32 - k)); }
const rnd = () => ((u32() >>> 5) * 67108864 + (u32() >>> 6)) / 9007199254740992; // [0,1)
const ri = (n) => Math.floor(rnd() * n);
const uni = (a, b) => a + (b - a) * rnd();
const sgn = () => (u32() & 1 ? -1 : 1);

const buf = new ArrayBuffer(8);
const f64 = new Float64Array(buf);
const u32v = new Uint32Array(buf);
function fromBits(hi, lo) { u32v[1] = hi >>> 0; u32v[0] = lo >>> 0; return f64[0]; }
function nudge(x, ulps) { // move x by `ulps` units in the last place (same sign side)
  if (!Number.isFinite(x) || x === 0) return x;
  f64[0] = x;
  let big = (BigInt(u32v[1]) << 32n) | BigInt(u32v[0]);
  big += BigInt(ulps);
  if (big < 0n) big = 0n;
  u32v[1] = Number((big >> 32n) & 0xffffffffn); u32v[0] = Number(big & 0xffffffffn);
  return f64[0];
}
const randomBits = () => fromBits(u32(), u32());
const logUniform = (lo, hi) => Math.exp(uni(Math.log(lo), Math.log(hi)));
const subnormal = () => fromBits(u32() & 0xfffff, u32()) * sgn();

const SPECIAL = [0, -0, Infinity, -Infinity, NaN, 1, -1, 2, -2, 0.5, -0.5, 3, 10, 0.1, 1e-300, -1e-300,
  1e300, -1e300, Number.MIN_VALUE, -Number.MIN_VALUE, 2.2250738585072014e-308, -2.2250738585072014e-308,
  Number.MAX_VALUE, -Number.MAX_VALUE, Number.EPSILON, 1 + Number.EPSILON, 1 - Number.EPSILON / 2,
  Math.PI, -Math.PI, Math.PI / 2, -Math.PI / 2, Math.PI / 4, Math.E, Math.LN2, 709.782712893384, -745.1332191019411,
  710.4758600739439, 22, 0.855469, 2.426265, 105414350, 2 ** 20, 2 ** 30, 2 ** 52, 2 ** 53, 2 ** 1023, 2 ** -1022,
  2 ** -26, 2 ** -27, 2 ** -28, 2 ** -54, 0.126, 0.125, 6381956970095103 * 2 ** 797, 5.319372648326541e+255,
  1e22, 1e15, 3.4061215800865545e+302];

// Trig-sensitive thresholds (high words), used with ulp nudges.
const THRESH = [0x3e500000, 0x3e400000, 0x3feb6000, 0x400368fd, 0x419921fb, 0x3fe921fb, 0x4002d97c, 0x413921fb,
  0x3fe59428, 0x3e300000, 0x3fdc0000, 0x3fe60000, 0x3ff30000, 0x40038000, 0x44100000, 0x3fd62e42, 0x3ff0a2b2,
  0x40862e42, 0x4043687a, 0x3fda827a, 0xbfd2bec4 & 0x7fffffff, 0x3c900000, 0x3fe00000, 0x3fef3333, 0x40360000,
  0x3c800000, 0x3fd33333, 0x3fe90000, 0x3ff921fb, 0x400921fb, 0x4012d97c, 0x401921fb];

function generic() {
  const c = ri(16);
  switch (c) {
    case 0: return randomBits();
    case 1: case 2: return sgn() * logUniform(1e-300, 1e300);
    case 3: return uni(-10, 10);
    case 4: return uni(-1e6, 1e6);
    case 5: case 6: return uni(-Math.PI, Math.PI);
    case 7: return SPECIAL[ri(SPECIAL.length)] * (ri(4) === 0 ? -1 : 1);
    case 8: { // near multiples of pi/4 and pi/2
      const k = ri(8) === 0 ? ri(2 ** 30) : ri(2000) - 1000;
      return nudge(k * (Math.PI / 4), ri(9) - 4);
    }
    case 9: { // threshold neighbourhoods
      const h = THRESH[ri(THRESH.length)];
      return sgn() * nudge(fromBits(h, 0), ri(41) - 20);
    }
    case 10: return sgn() * logUniform(2 ** 20, 1.7e308); // branred / large reduction
    case 11: return sgn() * logUniform(1e-20, 1);
    case 12: return subnormal();
    case 13: return sgn() * (ri(2000) - 1000) / (ri(3) === 0 ? 2 : 1);
    case 14: return uni(-1, 1);
    default: return sgn() * logUniform(1e-8, 1e8);
  }
}

const unaryDomain = {
  asin: () => uni(-1, 1), acos: () => uni(-1, 1),
  exp: () => uni(-750, 750), expm1: () => (ri(2) ? uni(-40, 720) : uni(-1, 1)),
  log: () => (ri(2) ? nudge(1, ri(2001) - 1000) : 1 + sgn() * logUniform(1e-17, 0.5)),
  log1p: () => (ri(2) ? uni(-1, 1) : sgn() * logUniform(1e-20, 0.999)),
  log2: () => (ri(2) ? nudge(1, ri(2001) - 1000) : logUniform(1e-300, 1e300)),
  log10: () => (ri(2) ? nudge(1, ri(2001) - 1000) : logUniform(1e-300, 1e300)),
  sinh: () => uni(-720, 720), cosh: () => uni(-720, 720), tanh: () => uni(-25, 25),
  atan: () => uni(-100, 100), cbrt: () => uni(-1000, 1000),
  sin: () => uni(-1e3, 1e3), cos: () => uni(-1e3, 1e3), tan: () => uni(-1e3, 1e3),
};

const unary = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  exp: Math.exp, expm1: Math.expm1, log: Math.log, log1p: Math.log1p, log2: Math.log2, log10: Math.log10,
  cbrt: Math.cbrt, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
};

function write(name, arr) { fs.writeFileSync(`${dir}/v_${name}.bin`, Buffer.from(arr.buffer)); }

for (const [name, f] of Object.entries(unary)) {
  const xs = [];
  for (const v of SPECIAL) { xs.push(v, -v, nudge(v, 1), nudge(v, -1)); }
  while (xs.length < N) xs.push(ri(3) === 0 ? unaryDomain[name]() : generic());
  const out = new Float64Array(xs.length * 2);
  for (let i = 0; i < xs.length; i++) { out[2 * i] = xs[i]; out[2 * i + 1] = f(xs[i]); }
  write(name, out);
}

// atan2
{
  const out = new Float64Array(N * 3);
  const sp = [0, -0, Infinity, -Infinity, NaN, 1, -1, 1e-300, -1e-300, 5e-324, -5e-324, 1e300];
  for (let i = 0; i < N; i++) {
    let y, x;
    const c = ri(6);
    if (c === 0) { y = sp[ri(sp.length)]; x = sp[ri(sp.length)]; }
    else if (c === 1) { y = generic(); x = sp[ri(sp.length)]; if (ri(2)) [x, y] = [y, x]; }
    else if (c === 2) { y = uni(-10, 10); x = uni(-10, 10); }
    else if (c === 3) { const a = uni(-Math.PI, Math.PI), r = logUniform(1e-10, 1e10); y = r * Math.sin(a); x = r * Math.cos(a); }
    else if (c === 4) { y = sgn() * logUniform(1e-300, 1e300); x = sgn() * logUniform(1e-300, 1e300); }
    else { y = generic(); x = generic(); }
    out[3 * i] = y; out[3 * i + 1] = x; out[3 * i + 2] = Math.atan2(y, x);
  }
  write('atan2', out);
}

// pow
{
  const out = new Float64Array(N * 3);
  const sp = [0, -0, Infinity, -Infinity, NaN, 1, -1, 2, -2, 0.5, -0.5, 3, -3, 1e-300, 5e-324, -5e-324, 1e300, -1e300,
    1 + Number.EPSILON, 1 - Number.EPSILON / 2, -(1 + Number.EPSILON), 2 ** 63, -(2 ** 63), 2 ** -65, -(2 ** -65), 2 ** 53, 2 ** 53 + 2];
  for (let i = 0; i < N; i++) {
    let x, y;
    const c = ri(14);
    switch (c) {
      case 0: x = sp[ri(sp.length)]; y = sp[ri(sp.length)]; break;
      case 1: x = generic(); y = sp[ri(sp.length)]; if (ri(2)) [x, y] = [y, x]; break;
      case 2: x = logUniform(1e-5, 1e5); y = uni(-10, 10); break;
      case 3: x = -logUniform(1e-5, 1e5); y = ri(201) - 100; break; // negative base, integer exp
      case 4: x = sgn() * logUniform(1e-3, 1e3); y = (ri(201) - 100) + 0.5; break; // half-integer exp
      case 5: x = nudge(1, ri(2001) - 1000) * (ri(4) ? 1 : -1); y = sgn() * logUniform(1, 1e20); break; // near 1, huge y
      case 6: { // results near overflow / underflow / subnormal range
        x = logUniform(1e-10, 1e10); if (x === 1) x = 2;
        const target = ri(2) ? uni(1015, 1030) : uni(-1080, -1015);
        y = target / Math.log2(x);
        if (ri(3) === 0) { y = Math.round(y); x = -x; }
        break;
      }
      case 7: x = logUniform(1e-300, 1e300); y = sgn() * logUniform(1e-25, 1e3); break;
      case 8: x = subnormal(); y = uni(-2, 2); break;
      case 9: x = uni(0, 10); y = uni(-50, 50); break;
      case 10: x = sgn() * logUniform(1e-300, 1e300); y = (ri(40) - 20) * (ri(2) ? 1 : 0.5); break;
      case 11: x = uni(0, 2); y = sgn() * logUniform(2 ** -80, 2 ** -50); break; // tiny exponents
      case 12: x = randomBits(); y = randomBits(); break;
      default: x = generic(); y = generic();
    }
    out[3 * i] = x; out[3 * i + 1] = y; out[3 * i + 2] = x ** y;
    if (i % 2 === 1) out[3 * i + 2] = Math.pow(x, y);
  }
  write('pow', out);
}

// hypot2 / hypot3 / hypotN
function hv() {
  const c = ri(8);
  if (c === 0) return [0, -0, Infinity, -Infinity, NaN, 1, -1, 5e-324, 1e308, 1e-308][ri(10)];
  if (c === 1) return sgn() * logUniform(1e-300, 1e300);
  if (c === 2) return sgn() * logUniform(1e-10, 1e10);
  if (c === 3) return generic();
  return uni(-1000, 1000);
}
{
  const out = new Float64Array(N * 3);
  for (let i = 0; i < N; i++) { const a = hv(), b = hv(); out[3 * i] = a; out[3 * i + 1] = b; out[3 * i + 2] = Math.hypot(a, b); }
  write('hypot2', out);
  const out3 = new Float64Array(N * 4);
  for (let i = 0; i < N; i++) { const a = hv(), b = hv(), c = hv(); out3[4 * i] = a; out3[4 * i + 1] = b; out3[4 * i + 2] = c; out3[4 * i + 3] = Math.hypot(a, b, c); }
  write('hypot3', out3);
  // hypotN: [n, a0..a5, expected], n in 0..6
  const outN = new Float64Array(N * 8);
  for (let i = 0; i < N; i++) {
    const n = ri(7); const a = [];
    for (let j = 0; j < n; j++) a.push(hv());
    outN[8 * i] = n; for (let j = 0; j < 6; j++) outN[8 * i + 1 + j] = j < n ? a[j] : 0;
    outN[8 * i + 7] = Math.hypot(...a);
  }
  write('hypotN', outN);
}
console.log('done', N);
