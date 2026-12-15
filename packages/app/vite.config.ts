import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { hashSources, TILE_SOURCES, WORLD_SOURCES } from './scripts/cache-fingerprints';

const packagesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * `virtual:world-cache-version` and `virtual:tile-cache-version`: fingerprints of the source that
 * decides what a world (`core` + `generator` + the worker's fixed route) or a compiled tile (that
 * + `tiles`) is (`scripts/cache-fingerprints.ts`). Cached worlds and tiles are kept under these fingerprints so data built by different code is
 * never opened. On the dev server, `/__world-cache-version` and `/__tile-cache-version` compute the
 * live fingerprint on demand so edits are noticed immediately without relying on file watchers.
 */
function cacheVersionPlugin(): Plugin {
  const worldId = 'virtual:world-cache-version';
  const worldResolved = `\0${worldId}`;
  const tileId = 'virtual:tile-cache-version';
  const tileResolved = `\0${tileId}`;
  const worldFingerprint = () => hashSources(packagesDir, WORLD_SOURCES);
  const tileFingerprint = () => hashSources(packagesDir, TILE_SOURCES);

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

const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export default defineConfig({
  base: process.env.BASE_PATH || '/',
  server: {
    headers: crossOriginIsolationHeaders,
  },
  preview: {
    headers: crossOriginIsolationHeaders,
  },
  build: {
    target: 'es2022',
  },
  plugins: [svelte(), cacheVersionPlugin()],
  worker: {
    format: 'es',
    plugins: () => [cacheVersionPlugin()],
  },
});
