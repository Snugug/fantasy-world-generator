import { defineConfig } from '@playwright/test';
import { CHROMIUM_LAUNCH_ARGS, PLAYWRIGHT_BASE_URL, PLAYWRIGHT_PORT } from './e2e/warm-cache.js';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 5,
  timeout: 60_000,
  // The test browser draws the map in software, and the page answers nothing while it draws: a
  // camera move can hold it for several seconds. A check made just before such a redraw gets its
  // next look only after it, so every check waits as long as a redraw can take.
  expect: { timeout: 30_000 },
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: PLAYWRIGHT_BASE_URL,
    viewport: { width: 1440, height: 900 },
    headless: true,
    reducedMotion: 'reduce',
    launchOptions: {
      args: CHROMIUM_LAUNCH_ARGS,
    },
  },
  webServer: {
    command: `pnpm build && pnpm exec vite preview --host 127.0.0.1 --port ${PLAYWRIGHT_PORT} --strictPort`,
    url: PLAYWRIGHT_BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
