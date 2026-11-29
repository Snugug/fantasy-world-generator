import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashSources, TILE_SOURCES, WORLD_SOURCES } from '../scripts/cache-fingerprints.js';

const e2eDir = path.dirname(fileURLToPath(import.meta.url));
export const APP_DIR = path.resolve(e2eDir, '..');
const PACKAGES_DIR = path.resolve(APP_DIR, '..');
export const WARM_CACHE_ROOT = path.join(APP_DIR, '.e2e-warm-cache');

export const PLAYWRIGHT_PORT = Number(process.env.PLAYWRIGHT_PORT ?? 4173);
export const PLAYWRIGHT_BASE_URL = `http://127.0.0.1:${PLAYWRIGHT_PORT}`;

export const CHROMIUM_LAUNCH_ARGS = [
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--enable-webgl',
  '--disable-gpu-compositing',
];

/**
 * Directory holding the pre-warmed Chromium profile (IndexedDB world + glyph atlas + overview
 * tiles, with session slices cleared) for the current generator + tile source fingerprint and port.
 */
export function getWarmProfileDir(): string {
  const worldFp = hashSources(PACKAGES_DIR, WORLD_SOURCES);
  const tileFp = hashSources(PACKAGES_DIR, TILE_SOURCES);
  return path.join(WARM_CACHE_ROOT, `${worldFp}-${tileFp}-p${PLAYWRIGHT_PORT}`);
}
