// Generates Array.prototype.sort test vectors (fixed seeds). Keys and comparator
// behaviour are derived from a mulberry32 PRNG that the Rust test replicates; we
// record hashes of the full comparator call sequence (index pairs) and of the
// final order, plus the call count.
import fs from 'node:fs';
const OUT = process.argv[2];
const NCASES = Number(process.argv[3] ?? 20000);

function mulberry(state) {
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0);
  };
}
const FLOATS = [NaN, Infinity, -Infinity, 0, -0, 1.5, -2, 3, 0.25, -0.5, 7, 1e300, -1e-300];
const RANDVALS = [-1, 1, 0, NaN, -0, 0.5, -1e-300, 2, -Infinity];

function hstep(h, x) {
  let h1 = Math.imul(h[0] ^ x, 16777619) >>> 0;
  let h2 = Math.imul(h[1] ^ ((x + 0x9e3779b9) >>> 0), 0x85ebca6b) >>> 0;
  h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  h[0] = h1; h[1] = h2;
}

export function makeCase(caseSeed, forcedN) {
  const r = mulberry(caseSeed);
  const ri = (n) => r() % n;
  let n;
  if (forcedN !== undefined) n = forcedN;
  else { const b = ri(10); n = b < 3 ? ri(10) : b < 7 ? 10 + ri(290) : 300 + ri(1701); }
  const keyMode = ri(5);
  const ms = [1, 2, 5, 20, 1000, n + 1];
  const m = ms[ri(ms.length)];
  const cmpKind = ri(8);
  const keys = new Array(n);
  for (let i = 0; i < n; i++) {
    let k;
    switch (keyMode) {
      case 0: k = ri(m); break;
      case 1: k = ri(16) === 0 ? ri(m) : Math.floor(i * m / (n + 1)); break; // mostly ascending
      case 2: k = ri(16) === 0 ? ri(m) : Math.floor((n - i) * m / (n + 1)); break; // mostly descending
      case 3: k = (i % (1 + (caseSeed % 97))) + ri(2); break; // sawtooth runs
      default: k = ri(3) === 0 ? FLOATS[ri(FLOATS.length)] : ri(m); break;
    }
    keys[i] = k;
  }
  const cseed = r();
  return { n, keyMode, m, cmpKind, keys, cseed };
}

function runCase(c) {
  const cr = mulberry(c.cseed);
  const calls = [0, 0x12345678];
  let ncalls = 0;
  const kinds = [
    (a, b) => a.k - b.k,
    (a, b) => b.k - a.k,
    (a, b) => RANDVALS[cr() % RANDVALS.length],
    (a, b) => { const d = ((a.k - b.k) % 3 + 3) % 3; return d === 0 ? 0 : d === 1 ? 1 : -1; },
    (a, b) => ((a.k + b.k) % 5 === 0) ? NaN : a.k - b.k,
    (a, b) => a.k > b.k,
    (a, b) => (cr() % 8 === 0) ? b.k - a.k : a.k - b.k,
    (a, b) => (a.k * 7 + b.k * 3) % 11 - 5,
  ];
  const f = kinds[c.cmpKind];
  const arr = c.keys.map((k, i) => ({ i, k }));
  arr.sort((a, b) => { ncalls++; hstep(calls, a.i); hstep(calls, b.i); return f(a, b); });
  const oh = [0, 0x12345678];
  for (const o of arr) hstep(oh, o.i);
  return [ncalls, calls[0], calls[1], oh[0], oh[1]];
}

const lines = [];
for (let i = 0; i < NCASES; i++) {
  const seed = (i * 7919 + 1) >>> 0;
  const c = makeCase(seed);
  lines.push([seed, -1, ...runCase(c)].join(' '));
}
// A few large cases.
for (let i = 0; i < 8; i++) {
  const seed = (0xABC000 + i) >>> 0;
  const c = makeCase(seed, 100000);
  lines.push([seed, 100000, ...runCase(c)].join(' '));
}
fs.writeFileSync(`${OUT}/sort_by.txt`, lines.join('\n') + '\n');

// ---- default comparator ----
const fr = mulberry(424242);
const fri = (n) => fr() % n;
const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
const hex = (x) => { f64[0] = x; return u32[1].toString(16).padStart(8, '0') + u32[0].toString(16).padStart(8, '0'); };
function rdouble() {
  switch (fri(8)) {
    case 0: u32[1] = fr(); u32[0] = fr(); return f64[0];
    case 1: return fri(2001) - 1000;
    case 2: return (fri(20001) - 10000) / 10 ** fri(6);
    case 3: return FLOATS[fri(FLOATS.length)];
    case 4: return (fr() / 4294967296 - 0.5) * 10 ** (fri(60) - 30);
    case 5: return fri(10) * 10 ** fri(30);
    case 6: return -fri(100) / 7;
    default: return fri(30);
  }
}
const dl = [];
for (let c = 0; c < 3000; c++) {
  const n = fri(4) === 0 ? fri(10) : fri(300);
  const a = Array.from({ length: n }, rdouble);
  const s = [...a].sort();
  dl.push(a.map(hex).join(',') + ' ' + s.map(hex).join(','));
}
fs.writeFileSync(`${OUT}/sort_default_f64.txt`, dl.join('\n') + '\n');

const PIECES = ['a', 'b', 'A', 'Z', '0', '9', ' ', 'é', 'ß', 'Ω', 'ж', '漢', '字', '', '�', '￿', 'Ａ', '😀', '😁', '𝄞', '\u{10FFFF}', '\u{1F600}a', 'ab', '', '\u0000', '~'];
const sl = [];
for (let c = 0; c < 3000; c++) {
  const n = fri(4) === 0 ? fri(10) : fri(300);
  const a = Array.from({ length: n }, () => { let s = ''; for (let k = fri(5); k > 0; k--) s += PIECES[fri(PIECES.length)]; return s; });
  const s = [...a].sort();
  sl.push(JSON.stringify([a, s]));
}
fs.writeFileSync(`${OUT}/sort_default_str.jsonl`, sl.join('\n') + '\n');
console.log('ok', lines.length, dl.length, sl.length);
