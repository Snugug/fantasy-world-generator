import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, chromium, expect } from '@playwright/test';
import { CHROMIUM_LAUNCH_ARGS, getWarmProfileDir } from './warm-cache.js';

export { expect };
/** Standard Playwright `test` with a fresh, completely empty browser profile (for first-visit tests). */
export const coldTest = base;

/** A copy of the warm profile in a new temporary folder, without the files that tie it to a running browser. */
function copyWarmProfile(): string {
  const warmDir = getWarmProfileDir();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-e2e-'));
  if (!fs.existsSync(path.join(warmDir, '.ready'))) {
    throw new Error(`No warm browser profile at ${warmDir}: global setup did not finish`);
  }
  fs.cpSync(warmDir, tmpDir, {
    recursive: true,
    filter: (src) => !['.ready', 'SingletonLock', 'SingletonCookie', 'SingletonSocket'].includes(path.basename(src)),
  });
  return tmpDir;
}

/**
 * Playwright `test` whose browser profile starts with the default world already kept in IndexedDB
 * (no session, no saves), so a test opens it in a few seconds without building it. Each test gets
 * its own copy of the profile, so nothing a test stores reaches another. The screen and touch
 * options of `test.use` apply.
 */
export const test = base.extend({
  context: async ({ baseURL, viewport, deviceScaleFactor, isMobile, hasTouch }, use, testInfo) => {
    const tmpDir = copyWarmProfile();
    const ctx = await chromium.launchPersistentContext(tmpDir, {
      headless: true,
      baseURL,
      viewport,
      deviceScaleFactor,
      isMobile,
      hasTouch,
      reducedMotion: testInfo.project.use.reducedMotion,
      args: CHROMIUM_LAUNCH_ARGS,
    });
    try {
      await use(ctx);
    } finally {
      await ctx.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  },
  page: async ({ context }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await use(page);
  },
});
