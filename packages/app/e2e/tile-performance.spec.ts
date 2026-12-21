import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 240_000 });

async function zoomCenterTo(page: Page, mapCanvas: Locator, targetZoom: number): Promise<void> {
  const close = page.getByTestId('inspector-close');
  if (await close.isVisible()) await close.click();
  await page.mouse.move(720, 450);
  for (let step = 0; step < 30; step++) {
    const cur = Number(await mapCanvas.getAttribute('data-zoom'));
    const diff = targetZoom - cur;
    if (Math.abs(diff) <= 0.25) break;
    const clampedStep = Math.max(-2.0, Math.min(2.0, diff));
    const dy = -clampedStep / 0.0022;
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(20);
  }
  const settled = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(Math.abs(settled - targetZoom)).toBeLessThanOrEqual(0.5);
}

async function waitForTilesSettled(page: Page, mapCanvas: Locator): Promise<void> {
  await expect(mapCanvas).toHaveAttribute('data-pending-tiles', '0', { timeout: 30_000 });
}

async function sampleCanvasColors(
  page: Page,
): Promise<{ total: number; nearBlack: number; uniqueBuckets: number }> {
  return page.evaluate(async () => {
    const capture = (
      window as unknown as {
        __fmgCaptureRgba?: () => Promise<{ width: number; height: number; rgba: Uint8Array }>;
      }
    ).__fmgCaptureRgba;
    if (!capture) return { total: 0, nearBlack: 0, uniqueBuckets: 0 };
    const { width: w, height: h, rgba: buf } = await capture();
    if (w <= 0 || h <= 0 || buf.length < w * h * 4) {
      return { total: 0, nearBlack: 0, uniqueBuckets: 0 };
    }
    const x0 = Math.floor(w * 0.15);
    const y0 = Math.floor(h * 0.15);
    const rw = Math.max(1, Math.floor(w * 0.7));
    const rh = Math.max(1, Math.floor(h * 0.7));
    const buckets = new Set<string>();
    let total = 0;
    let nearBlack = 0;
    for (let gx = 1; gx <= 9; gx++) {
      for (let gy = 1; gy <= 7; gy++) {
        const sx = Math.min(w - 1, x0 + Math.floor((gx / 10) * rw));
        const sy = Math.min(h - 1, y0 + Math.floor((gy / 8) * rh));
        const off = (sy * w + sx) * 4;
        const r = buf[off]!;
        const g = buf[off + 1]!;
        const b = buf[off + 2]!;
        total++;
        if (r < 16 && g < 16 && b < 16) {
          nearBlack++;
        }
        buckets.add(`${r >> 3},${g >> 3},${b >> 3}`);
      }
    }
    return { total, nearBlack, uniqueBuckets: buckets.size };
  });
}

async function countWorldAndAtlasCaches(page: Page): Promise<{ worlds: number; atlases: number }> {
  return page.evaluate(async () => {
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
    const [worlds, atlases] = await Promise.all([
      countStore('fantasy-maps-world-cache', 'worlds'),
      countStore('fantasy-maps-glyph-atlas-cache', 'atlases'),
    ]);
    return { worlds, atlases };
  });
}

async function centerCapitalForTilePerf(page: Page, mapCanvas: Locator): Promise<void> {
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  for (let attempt = 0; attempt < 2; attempt++) {
    const capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
    const capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
    const dx = 720 - capX;
    const dy = 450 - capY;
    if (Math.hypot(dx, dy) < 8) break;
    const startX = Math.max(400, Math.min(1040, capX));
    const startY = Math.max(120, Math.min(780, capY));
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + dx, startY + dy, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(100);
  }
  const capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  const capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  await mapCanvas.click({ position: { x: capX, y: capY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('inspector-close').click();
}

async function verifyRapidZoomOutZeroBlackPops(page: Page, mapCanvas: Locator): Promise<void> {
  await page.mouse.move(720, 450);
  for (const target of [12.0, 8.0, 5.0, 3.0]) {
    const cur = Number(await mapCanvas.getAttribute('data-zoom'));
    const steps = Math.max(1, Math.ceil(Math.abs(cur - target) / 1.4));
    const perStep = (cur - target) / steps;
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(0, perStep / 0.0022);
    }
    const midZoomSample = await sampleCanvasColors(page);
    expect(midZoomSample.nearBlack).toBe(0);
    expect(midZoomSample.uniqueBuckets).toBeGreaterThan(2);
  }
  await waitForTilesSettled(page, mapCanvas);
}

test('zero black pops on rapid zoom-out and reload-resistant city/world tile caching', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const locUrl = msg.location().url ?? '';
      if (locUrl.includes('fonts.googleapis.com') || locUrl.includes('fonts.gstatic.com')) return;
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('/');
  await waitForWorld(page);
  const mapCanvas = page.getByTestId('map-canvas');
  const toggleAtlasBtn = page.getByTestId('toggle-generator-panel');
  if ((await toggleAtlasBtn.getAttribute('aria-expanded')) === 'true') {
    await toggleAtlasBtn.click();
  }
  await centerCapitalForTilePerf(page, mapCanvas);

  const tColdStart = Date.now();
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  const coldZ16Ms = Date.now() - tColdStart;

  const z16Sample = await sampleCanvasColors(page);
  expect(z16Sample.nearBlack).toBe(0);
  expect(z16Sample.uniqueBuckets).toBeGreaterThan(4);

  await verifyRapidZoomOutZeroBlackPops(page, mapCanvas);

  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);

  await expect
    .poll(async () => {
      const stats = await countWorldAndAtlasCaches(page);
      return stats.worlds > 0 && stats.atlases > 0;
    }, { timeout: 5_000 })
    .toBe(true);
  const cacheStats = await countWorldAndAtlasCaches(page);
  expect(cacheStats.worlds).toBeGreaterThan(0);
  expect(cacheStats.atlases).toBeGreaterThan(0);

  await page.reload();
  await waitForWorld(page);
  const tWarmStart = Date.now();
  await waitForTilesSettled(page, mapCanvas);
  const warmZ16SettleMs = Date.now() - tWarmStart;

  const reloadedZ16 = await sampleCanvasColors(page);
  expect(reloadedZ16.nearBlack).toBe(0);
  expect(reloadedZ16.uniqueBuckets).toBeGreaterThan(4);
  console.log(
    `[tile-perf] coldZoomToZ16=${coldZ16Ms}ms | warmReloadZ16Settle=${warmZ16SettleMs}ms | cachedWorlds=${cacheStats.worlds} | cachedAtlases=${cacheStats.atlases}`,
  );

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
