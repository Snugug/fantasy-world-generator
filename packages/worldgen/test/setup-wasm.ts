import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initWorldgen } from '../src/index.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const WASM_PATH = join(HERE, '..', 'wasm', 'fmg_wasm_bg.wasm');

await initWorldgen(readFileSync(WASM_PATH));
