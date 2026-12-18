import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';
import {
  CHROMIUM_LAUNCH_ARGS,
  getWarmProfileDir,
  PLAYWRIGHT_BASE_URL,
  WARM_CACHE_ROOT,
} from './warm-cache.js';

async function waitForIdbWarm(page: import('@playwright/test').Page): Promise<void> {
  const deadline = Date.now() + 20_000;
  let seen = '';
  while (Date.now() < deadline) {
    const counts = await page.evaluate(async () => {
      // Opening a database that does not exist yet creates it empty, and the app, opening it
      // afterwards at the same version, never gets to add its stores. So only databases the app
      // has already made are opened here.
      const made = new Set((await indexedDB.databases()).map((d) => d.name));
      const countStore = (dbName: string, storeName: string): Promise<number> =>
        new Promise((resolve) => {
          if (!made.has(dbName)) {
            resolve(0);
            return;
          }
          const req = indexedDB.open(dbName);
          req.onerror = () => resolve(0);
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.close();
              resolve(0);
              return;
            }
            const tx = db.transaction(storeName, 'readonly');
            const c = tx.objectStore(storeName).count();
            c.onsuccess = () => {
              const n = c.result;
              db.close();
              resolve(n);
            };
            c.onerror = () => {
              db.close();
              resolve(0);
            };
          };
        });
      const [worlds, atlases, tiles] = await Promise.all([
        countStore('fantasy-maps-world-cache', 'worlds'),
        countStore('fantasy-maps-glyph-atlas-cache', 'atlases'),
        countStore('fantasy-maps-tile-cache', 'tiles'),
      ]);
      return { worlds, atlases, tiles };
    });
    if (counts.worlds >= 1 && counts.atlases >= 1 && counts.tiles >= 6) return;
    seen = `${counts.worlds} worlds, ${counts.atlases} atlases, ${counts.tiles} tiles`;
    await page.waitForTimeout(200);
  }
  throw new Error(
    `Timed out waiting for IndexedDB world/atlas/tile caches to flush (need 1 world, 1 atlas, 6 tiles; saw ${seen})`,
  );
}

function removeSingletonLocks(dir: string): void {
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'RunningChromeVersion']) {
    fs.rmSync(path.join(dir, name), { force: true });
  }
}

export default async function globalSetup(): Promise<void> {
  const targetDir = getWarmProfileDir();
  const readyMarker = path.join(targetDir, '.ready');
  if (fs.existsSync(readyMarker)) {
    return;
  }

  fs.mkdirSync(WARM_CACHE_ROOT, { recursive: true });
  // Prune stale warm profiles from previous source fingerprints
  for (const entry of fs.readdirSync(WARM_CACHE_ROOT)) {
    const full = path.join(WARM_CACHE_ROOT, entry);
    if (full !== targetDir) {
      fs.rmSync(full, { recursive: true, force: true });
    }
  }

  const tmpDir = path.join(WARM_CACHE_ROOT, `.tmp-${process.pid}-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  const ctx = await chromium.launchPersistentContext(tmpDir, {
    headless: true,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    args: CHROMIUM_LAUNCH_ARGS,
  });

  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(PLAYWRIGHT_BASE_URL);
    await page.getByTestId('loading-overlay').waitFor({ state: 'detached', timeout: 120_000 });
    await page
      .locator('[data-testid="world-summary"][data-settlements]')
      .waitFor({ state: 'attached', timeout: 120_000 });
    await page
      .locator('[data-testid="map-canvas"][data-pending-tiles="0"]')
      .waitFor({ state: 'attached', timeout: 30_000 });
    await waitForIdbWarm(page);

    // Clear session slices so every test using the warm cache starts from a clean default session.
    // Navigate to an empty same-origin document so the app's pagehide handler doesn't re-write slices.
    await page.route(`${PLAYWRIGHT_BASE_URL}/__e2e-clean`, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }),
    );
    await page.goto(`${PLAYWRIGHT_BASE_URL}/__e2e-clean`);
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase('fantasy-maps-studio');
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
      try {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry('saves', { recursive: true }).catch(() => {});
      } catch {
        // OPFS unavailable
      }
    });
  } catch (err) {
    await ctx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }

  await ctx.close();
  removeSingletonLocks(tmpDir);
  fs.writeFileSync(path.join(tmpDir, '.ready'), new Date().toISOString());
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.renameSync(tmpDir, targetDir);
}
