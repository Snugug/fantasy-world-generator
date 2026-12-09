/**
 * Writes the TypeScript reference `generateWorld(params)` (one go, transport included) as
 * `<checkpointDir>/<world>/world.jsb`: the exact object the app receives, key order included.
 *
 *   node one-go.mjs <checkpointDir> [world ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import { generateWorld } from '../../generator/src/world/remap-world-geometry.js';
import { encodeJsb } from '../src/jsb.js';
import { WORLDS } from './worlds.js';

const [dir, ...names] = process.argv.slice(2);
if (!dir) throw new Error('usage: one-go <checkpointDir> [world ...]');
const specs = WORLDS.filter((w) => w.base === undefined && (names.length === 0 || names.includes(w.name)));
for (const spec of specs) {
  const t0 = performance.now();
  const state = generateWorld(spec.params);
  const ms = performance.now() - t0;
  fs.mkdirSync(path.join(dir, spec.name), { recursive: true });
  fs.writeFileSync(path.join(dir, spec.name, 'world.jsb'), encodeJsb(state));
  console.log(`[${spec.name}] generateWorld ${ms.toFixed(0)} ms`);
}
