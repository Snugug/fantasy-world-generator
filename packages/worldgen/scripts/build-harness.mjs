// Bundles the differential-test harness (TypeScript reference side) into harness/dist/*.mjs.
import { build } from 'esbuild';
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entries = fs.readdirSync(path.join(root, "harness")).filter((f) => f.endsWith(".ts") && !["jsb.ts", "compare.ts", "worlds.ts"].includes(f)).map((f) => f.slice(0, -3));

await build({
  entryPoints: entries.map((e) => path.join(root, 'harness', `${e}.ts`)),
  outdir: path.join(root, 'harness', 'dist'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: 'linked',
  logLevel: 'warning',
  outExtension: { '.js': '.mjs' },
});
