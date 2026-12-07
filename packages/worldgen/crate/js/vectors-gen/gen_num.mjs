// Generates JS number<->string test vectors (fixed seed).
import fs from 'node:fs';
const OUT = process.argv[2];
let seed = 0x9e3779b9;
function rnd() { // mulberry32
  seed = (seed + 0x6D2B79F5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0);
}
const ri = (n) => rnd() % n;
const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
const hex = (x) => { f64[0] = x; return u32[1].toString(16).padStart(8, '0') + u32[0].toString(16).padStart(8, '0'); };
const fromBits = (hi, lo) => { u32[1] = hi; u32[0] = lo; return f64[0]; };
const nextUp = (x) => { f64[0] = x; if (u32[0] === 0xffffffff) { u32[0] = 0; u32[1]++; } else u32[0]++; return f64[0]; };
const nextDown = (x) => { f64[0] = x; if (u32[0] === 0) { u32[0] = 0xffffffff; u32[1]--; } else u32[0]--; return f64[0]; };
const specials = [0, -0, NaN, Infinity, -Infinity, 1e21, -1e21, nextDown(1e21), nextUp(1e21), 5e-324, -5e-324, 2.2250738585072014e-308,
  2.225073858507201e-308, Number.MAX_VALUE, Number.MIN_VALUE, 0.5, 1.5, 2.5, -2.5, 1.005, 1.45, 1.55, 0.125, 0.375, 8.345, 10.235, 1.0005,
  123.456, 0.1, 0.2, 0.3, 1e-7, 1e-6, 9.999999e-7, 123456789012345680000, 2 ** 53, 2 ** 53 + 2, 2 ** 31, -(2 ** 31), 2 ** 32, 4.35, 1.255, 1e20, 1.5e300, 1e-300];
function randDouble() {
  const k = ri(16);
  let x;
  switch (k) {
    case 0: case 1: x = fromBits(rnd(), rnd()); break; // all magnitudes incl NaN/subnormal
    case 2: x = ri(2000001) - 1000000; break;
    case 3: x = (ri(200001) - 100000) / 10 ** ri(8); break;
    case 4: { const d = ri(10); x = (2 * ri(100000) + 1) / 2 / 10 ** d; break; } // ties at various digits
    case 5: x = specials[ri(specials.length)]; break;
    case 6: x = fromBits(ri(0x100000), rnd()); break; // subnormals
    case 7: x = rnd() * 2 ** (ri(140) - 70); break;
    case 8: x = (rnd() / 4294967296) * 10 ** (ri(44) - 22); break;
    case 9: x = 1e21 * (0.9 + (rnd() / 4294967296) * 0.2); break;
    case 10: { const b = 10 ** (ri(40) - 20); x = ri(3) === 0 ? nextUp(b) : ri(2) ? nextDown(b) : b; break; }
    case 11: x = Math.round(rnd() * 1000) / 1000 + ri(1000); break;
    case 12: x = (ri(1 << 20)) * 2 ** (ri(120) - 60); break;
    case 13: x = Number((rnd() / 4294967296 * 100).toFixed(ri(6))); break;
    case 14: x = 2 ** (ri(2098) - 1074); break;
    default: x = (rnd() / 4294967296 - 0.5) * 10 ** ri(25);
  }
  if (ri(2) && k !== 5) x = -x;
  return x;
}
const N = 250000;
const lines = { tostring: [], tofixed: [], toprecision: [], radix: [] };
for (let i = 0; i < N; i++) {
  const x = randDouble();
  lines.tostring.push(hex(x) + '\t' + String(x));
  const d = ri(4) === 0 ? ri(101) : ri(21);
  lines.tofixed.push(hex(x) + '\t' + d + '\t' + x.toFixed(d));
  const p = ri(4) === 0 ? 1 + ri(100) : 1 + ri(21);
  lines.toprecision.push(hex(x) + '\t' + p + '\t' + x.toPrecision(p));
  const r = 2 + ri(35);
  lines.radix.push(hex(x) + '\t' + r + '\t' + x.toString(r));
}
for (const [k, v] of Object.entries(lines)) fs.writeFileSync(`${OUT}/${k}.tsv`, v.join('\n') + '\n');

// ---- string -> number ----
const WS = ['\t', '\n', '\v', '\f', '\r', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　', '﻿'];
const NONWS = ['᠎', '​', '\u0085', 'é', '漢', '😀', '⁠'];
const DIG36 = '0123456789abcdefghijklmnopqrstuvwxyz';
const pick = (a) => a[ri(a.length)];
function digits(n, radix) { let s = ''; for (let i = 0; i < n; i++) { const d = ri(radix); let c = DIG36[d]; if (d >= 10 && ri(2)) c = c.toUpperCase(); s += c; } return s; }
function randLen() { const k = ri(10); return k < 6 ? 1 + ri(6) : k < 9 ? ri(25) : ri(420); }
function randStr() {
  let s = '';
  const t = ri(12);
  if (t === 0) { // stringified number
    const x = randDouble();
    const f = ri(5);
    s = f === 0 ? String(x) : f === 1 ? x.toExponential(ri(21)) : f === 2 ? x.toFixed(ri(25)) : f === 3 ? x.toPrecision(1 + ri(30)) : x.toString(pick([2, 8, 16, 36]));
  } else {
    if (ri(3) === 0) for (let n = ri(4); n > 0; n--) s += pick(WS);
    if (ri(3) === 0) s += pick(['+', '-', '+', '-', '--', '+-', ' ']);
    const kind = ri(8);
    if (kind === 0) s += pick(['0x', '0X', '0o', '0O', '0b', '0B', '0', '00', 'x', '0x0']) + digits(randLen(), pick([2, 8, 16, 16, 10]));
    else if (kind === 1) s += pick(['Infinity', 'Infinit', 'infinity', 'NaN', 'Infinityx', 'INFINITY', 'Inf', 'I']);
    else if (kind === 2) s += digits(randLen(), 16);
    else if (kind === 3) s += digits(randLen(), 36);
    else {
      s += digits(randLen(), 10);
      if (ri(2)) s += '.' + digits(randLen(), 10);
      if (ri(3) === 0) s += pick(['e', 'E', 'e+', 'e-', 'E-']) + digits(ri(5), 10);
    }
    if (ri(3) === 0) for (let n = ri(3); n > 0; n--) s += pick(WS);
    if (ri(4) === 0) s += pick(['x', 'z', '.', 'e', '_', '1', '.5', 'e3', 'Infinity', '0x1', ' 5']);
    if (ri(8) === 0) s += pick(NONWS);
    if (ri(16) === 0) s = pick(NONWS) + s;
  }
  return s;
}
const fixed = ['', ' ', '0', '-0', '+0', '0x', '0x10', '-0x10', '0b101', '0o17', '0b', '0o', '1e', '1e+', '.', '.e1', '1.', '.5', '+.5', '-.5', '1.e5',
  'Infinity', '-Infinity', '+Infinity', ' Infinity ', 'Infinityx', '1_000', '0x1p3', '   12abc', '0.0000001', '1e1000', '-1e1000', '1e-400',
  '0x' + 'f'.repeat(300), '0x1fffffffffffff8', '0x20000000000001', '0x20000000000003', '0x20000000000001000000001', '9007199254740993', '00012', '0x0x1',
  '-0x', '+0x1', '᠎1', '1᠎', '﻿12﻿', '12 3', '1e5 ', '  -  1', '0.1e-2', '٣', '-0x0', '0x0 ', '0x 1', '-', '+', '0b2', '0o8',
  '1'.repeat(400), '0.' + '0'.repeat(400) + '1', '9'.repeat(309), '9'.repeat(310)];
const strs = fixed.slice();
while (strs.length < N) strs.push(randStr());
const radices = [undefined, 0, 2, 3, 4, 5, 7, 8, 10, 12, 16, 20, 32, 35, 36, 1, 37];
const pint = [], pfl = [], tnum = [];
for (let i = 0; i < strs.length; i++) {
  const s = strs[i];
  const r = ri(3) === 0 ? undefined : radices[ri(radices.length)];
  pint.push(JSON.stringify([s, r === undefined ? null : r, hex(parseInt(s, r))]));
  pfl.push(JSON.stringify([s, hex(parseFloat(s))]));
  tnum.push(JSON.stringify([s, hex(Number(s))]));
}
fs.writeFileSync(`${OUT}/parseint.jsonl`, pint.join('\n') + '\n');
fs.writeFileSync(`${OUT}/parsefloat.jsonl`, pfl.join('\n') + '\n');
fs.writeFileSync(`${OUT}/tonumber.jsonl`, tnum.join('\n') + '\n');
console.log('ok', N, strs.length);
