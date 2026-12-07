// node wasm_check.mjs <wasm> <vecdir> [bench]
import fs from 'node:fs';
const [wasmPath, dir, mode] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {});
const ex = instance.exports;
const NAMES = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'exp', 'expm1', 'log', 'log1p', 'log2',
  'log10', 'cbrt', 'sinh', 'cosh', 'tanh', 'pow', 'hypot2', 'hypot3', 'hypotN'];
const ARITY = (fid) => (fid === 6 || fid === 17 || fid === 18 ? 2 : fid === 19 ? 3 : fid === 20 ? 7 : 1);
if (mode === 'bench') {
  const n = 1 << 16;
  const ptr = ex.buf_alloc(n);
  const buf = new Float64Array(ex.memory.buffer, ptr, n);
  for (const [fid, name, gen] of [[0, 'sin', () => (Math.random() - 0.5) * 20], [1, 'cos', () => (Math.random() - 0.5) * 20],
    [6, 'atan2', () => (Math.random() - 0.5) * 200], [7, 'exp', () => (Math.random() - 0.5) * 20],
    [17, 'pow', () => Math.random() * 10], [18, 'hypot2', () => (Math.random() - 0.5) * 2000]]) {
    for (let i = 0; i < n; i++) buf[i] = gen();
    const js = { 0: Math.sin, 1: Math.cos, 6: Math.atan2, 7: Math.exp, 17: Math.pow, 18: Math.hypot }[fid];
    const xs = Float64Array.from(buf);
    ex.bench(fid, n, 5);
    const reps = 10;
    let best = Infinity, bestJs = Infinity, acc = 0;
    for (let trial = 0; trial < 60; trial++) {
      const t0 = process.hrtime.bigint();
      ex.bench(fid, n, reps);
      best = Math.min(best, Number(process.hrtime.bigint() - t0) / ((n - 1) * reps));
      const t1 = process.hrtime.bigint();
      for (let r = 0; r < reps; r++) for (let i = 0; i < n - 1; i++) acc += js(xs[i], xs[i + 1]);
      bestJs = Math.min(bestJs, Number(process.hrtime.bigint() - t1) / ((n - 1) * reps));
    }
    console.log(`wasm ${name}: ${best.toFixed(2)} ns/call   (JS Math.${name === 'hypot2' ? 'hypot' : name} in node: ${bestJs.toFixed(2)} ns/call)`);
  }
  // JS reference timing for the same inputs
  process.exit(0);
}
let total = 0;
for (let fid = 0; fid < NAMES.length; fid++) {
  const name = NAMES[fid];
  const file = `${dir}/v_${name}.bin`;
  if (!fs.existsSync(file)) { console.log(`${name}: missing`); continue; }
  const bytes = fs.readFileSync(file);
  const n = bytes.length / 8;
  const ptr = ex.buf_alloc(n);
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  const bad = ex.run_check(fid, n);
  const recs = n / (ARITY(fid) + 1);
  let msg = `${name.padStart(7)}: ${bad} / ${recs} mismatches (wasm32)`;
  if (bad > 0) {
    const first = ex.first_bad();
    const f = new Float64Array(bytes.buffer, bytes.byteOffset, n);
    const rec = ARITY(fid) + 1;
    msg += ` first=${JSON.stringify(Array.from(f.subarray(first * rec, first * rec + rec)))}`;
  }
  console.log(msg);
  total += bad;
}
console.log('total wasm mismatches:', total);
process.exit(total === 0 ? 0 : 1);
