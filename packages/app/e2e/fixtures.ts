import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test as base, chromium, expect } from '@playwright/test';
import { CHROMIUM_LAUNCH_ARGS, getWarmProfileDir } from './warm-cache.js';

export { expect };
/** Standard Playwright `test` with a fresh, completely empty browser profile (for cold-boot tests). */
export const coldTest = base;

/**
 * Playwright `test` whose browser profile starts with the default 32k world, its SDF glyph atlas,
 * and overview tiles pre-warmed in IndexedDB (session slices and OPFS saves are empty).
 * Each test gets its own isolated profile copy, so reloads, multi-tab contexts, OPFS saves,
 * and `addInitScript` calls never leak across tests.
 */
export const test = base.extend({
  context: async ({}, use, testInfo) => {
    const warmDir = getWarmProfileDir();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-e2e-'));
    if (fs.existsSync(path.join(warmDir, '.ready'))) {
      fs.cpSync(warmDir, tmpDir, {
        recursive: true,
        filter: (src) => {
          const name = path.basename(src);
          return (
            name !== '.ready' &&
            name !== 'SingletonLock' &&
            name !== 'SingletonCookie' &&
            name !== 'SingletonSocket'
          );
        },
      });
    }

    const ctx = await chromium.launchPersistentContext(tmpDir, {
      headless: true,
      baseURL: testInfo.project.use.baseURL,
      viewport: testInfo.project.use.viewport,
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
