import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * `virtual:world-cache-version`: a fingerprint of the source that decides what a world is (core and
 * generator). The worker keeps finished worlds under it, so a world built by other code is never
 * opened. The module holds the fingerprint of the build (or of the dev server's start); the dev
 * server also answers `/__world-cache-version` with the fingerprint of the files as they are at
 * that moment, which the worker asks for when it starts. That does not lean on the file watcher,
 * which can miss a write.
 */
function worldCacheVersion(): Plugin {
  const id = 'virtual:world-cache-version';
  const resolved = `\0${id}`;
  const roots = ['core', 'generator'].map((p) => resolve(here, '..', p, 'src'));
  const fingerprint = (): string => {
    const hash = createHash('sha1');
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else hash.update(path).update(readFileSync(path));
      }
    };
    for (const root of roots) walk(root);
    return hash.digest('hex').slice(0, 16);
  };
  return {
    name: 'world-cache-version',
    resolveId: (source) => (source === id ? resolved : null),
    load: (loaded) => (loaded === resolved ? `export default ${JSON.stringify(fingerprint())};` : null),
    configureServer(server) {
      server.middlewares.use('/__world-cache-version', (_req, res) => {
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('Cache-Control', 'no-store');
        res.end(fingerprint());
      });
    },
  };
}

export default defineConfig({
  plugins: [svelte(), worldCacheVersion()],
  worker: {
    format: 'es',
    plugins: () => [worldCacheVersion()],
  },
});
