// Bundles and runs gen-namebase-data.ts (regenerates the Rust namebase tables from the TS modules).
import { build } from 'esbuild';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-nb-'));
const out = path.join(dir, 'gen.mjs');
await build({
  entryPoints: [path.join(here, 'gen-namebase-data.ts')],
  outfile: out,
  bundle: true,
  platform: 'node',
  format: 'esm',
  logLevel: 'warning',
});
process.argv[2] = path.resolve(here, '..');
await import(pathToFileURL(out).href);
fs.rmSync(dir, { recursive: true, force: true });
