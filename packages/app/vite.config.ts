import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const here = dirname(fileURLToPath(import.meta.url));

function hashSourceRoots(packages: readonly string[]): string {
  const hash = createHash('sha1');
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else hash.update(path).update(readFileSync(path));
    }
  };
  for (const pkg of packages) {
    walk(resolve(here, '..', pkg, 'src'));
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * `virtual:world-cache-version` and `virtual:tile-cache-version`: fingerprints of the source that
 * decides what a world (`core` + `generator`) or a compiled tile (`core` + `generator` + `tiles`)
 * is. Cached worlds and tiles are kept under these fingerprints so data built by different code is
 * never opened. On the dev server, `/__world-cache-version` and `/__tile-cache-version` compute the
 * live fingerprint on demand so edits are noticed immediately without relying on file watchers.
 */
function cacheVersionPlugin(): Plugin {
  const worldId = 'virtual:world-cache-version';
  const worldResolved = `\0${worldId}`;
  const tileId = 'virtual:tile-cache-version';
  const tileResolved = `\0${tileId}`;
  const worldFingerprint = () => hashSourceRoots(['core', 'generator']);
  const tileFingerprint = () => hashSourceRoots(['core', 'generator', 'tiles']);

  return {
    name: 'world-cache-version',
    resolveId(source) {
      if (source === worldId) return worldResolved;
      if (source === tileId) return tileResolved;
      return null;
    },
    load(loaded) {
      if (loaded === worldResolved) return `export default ${JSON.stringify(worldFingerprint())};`;
      if (loaded === tileResolved) return `export default ${JSON.stringify(tileFingerprint())};`;
      return null;
    },
    configureServer(server) {
      server.middlewares.use('/__world-cache-version', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Cache-Control', 'no-store');
        res.end(worldFingerprint());
      });
      server.middlewares.use('/__tile-cache-version', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Cache-Control', 'no-store');
        res.end(tileFingerprint());
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), cacheVersionPlugin()],
  worker: {
    format: 'es',
    plugins: () => [cacheVersionPlugin()],
  },
});
