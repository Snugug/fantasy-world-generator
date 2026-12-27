import fs from 'node:fs';
import path from 'node:path';
import { chromium, expect } from '@playwright/test';
import { latestKeptWorldTime } from './helpers.js';
import {
  CHROMIUM_LAUNCH_ARGS,
  getWarmProfileDir,
  PLAYWRIGHT_BASE_URL,
  WARM_CACHE_ROOT,
} from './warm-cache.js';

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
    // The world is kept a moment after it is shown; the profile is copied only once it is there.
    await expect.poll(() => latestKeptWorldTime(page), { timeout: 20_000 }).toBeGreaterThan(0);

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
