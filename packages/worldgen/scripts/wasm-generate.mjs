// Runs the WASM `generateWorld` (wasm/, from scripts/build-wasm.sh) on a params checkpoint and
// writes the world as JSB, for comparison with the TS reference by harness/dist/compare-cli.mjs.
//
//   node scripts/wasm-generate.mjs <params.jsb> <out.jsb> [--runs N]
//
// Prints `wasm-generate: <ms> ms` (the fastest of N runs in one instance; the first includes
// nothing but the call: instantiation is done beforehand).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The generator's thread helper (wasm-bindgen-rayon) listens on a worker's `self` as it loads; Node
// has none and starts no threads, so Rayon runs on this thread.
globalThis.self ??= new EventTarget();
const { default: initWasm, generate_world } = await import('../wasm/fmg_wasm.js');

const [input, output, ...rest] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: wasm-generate.mjs <params.jsb> <out.jsb> [--runs N]');
  process.exit(2);
}
const runs = rest[0] === '--runs' ? Number(rest[1]) : 1;
const here = path.dirname(fileURLToPath(import.meta.url));
await initWasm({ module_or_path: fs.readFileSync(path.join(here, '../wasm/fmg_wasm_bg.wasm')) });
const params = fs.readFileSync(input);
let best = Infinity;
let out;
const times = [];
for (let i = 0; i < runs; i++) {
  const t0 = performance.now();
  out = generate_world(params, false, undefined);
  const ms = performance.now() - t0;
  times.push(ms.toFixed(1));
  best = Math.min(best, ms);
}
fs.writeFileSync(output, out);
console.log(`wasm-generate: ${best.toFixed(1)} ms (runs: ${times.join(', ')})`);
