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
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="map-canvas"]') as HTMLCanvasElement | null;
    if (!canvas) return { total: 0, nearBlack: 0, uniqueBuckets: 0 };
    // Force a synchronous paint into the drawing buffer before readPixels (preserveDrawingBuffer is false).
    window.dispatchEvent(new Event('resize'));
    const gl = canvas.getContext('webgl2');
    if (!gl) return { total: 0, nearBlack: 0, uniqueBuckets: 0 };
    const w = canvas.width;
    const h = canvas.height;
    const x0 = Math.floor(w * 0.15);
    const y0 = Math.floor(h * 0.15);
    const rw = Math.max(1, Math.floor(w * 0.7));
    const rh = Math.max(1, Math.floor(h * 0.7));
    // One single readPixels call avoids 63 separate SwiftShader pipeline flushes.
    const buf = new Uint8Array(rw * rh * 4);
    gl.readPixels(x0, y0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const buckets = new Set<string>();
    let total = 0;
    let nearBlack = 0;
    for (let gx = 1; gx <= 9; gx++) {
      for (let gy = 1; gy <= 7; gy++) {
        const sx = Math.min(rw - 1, Math.floor((gx / 10) * rw));
        const sy = Math.min(rh - 1, Math.floor((gy / 8) * rh));
        const off = (sy * rw + sx) * 4;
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

async function countTileCacheEntries(page: Page): Promise<{ tiles: number; cities: number }> {
  return page.evaluate(
    () =>
      new Promise<{ tiles: number; cities: number }>((resolve) => {
        const req = indexedDB.open('fantasy-maps-tile-cache');
        req.onerror = () => resolve({ tiles: 0, cities: 0 });
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('tiles') || !db.objectStoreNames.contains('cities')) {
            db.close();
            resolve({ tiles: 0, cities: 0 });
            return;
          }
          const tx = db.transaction(['tiles', 'cities'], 'readonly');
          const tReq = tx.objectStore('tiles').count();
          const cReq = tx.objectStore('cities').count();
          let tiles = 0;
          let cities = 0;
          tReq.onsuccess = () => {
            tiles = tReq.result;
          };
          cReq.onsuccess = () => {
            cities = cReq.result;
          };
          tx.oncomplete = () => {
            db.close();
            resolve({ tiles, cities });
          };
          tx.onerror = () => {
            db.close();
            resolve({ tiles: 0, cities: 0 });
          };
        };
      }),
  );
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

  // Pan the capital to viewport center so z16 lands directly on street-level city architecture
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

  // 1. Zoom in deeply to z16 street view and measure cold city settle
  const tColdStart = Date.now();
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  const coldZ16Ms = Date.now() - tColdStart;

  const z16Sample = await sampleCanvasColors(page);
  expect(z16Sample.nearBlack).toBe(0);
  expect(z16Sample.uniqueBuckets).toBeGreaterThan(4);

  // 2. Rapidly zoom out across multiple zoom levels (z16 -> z12 -> z8 -> z5 -> z3)
  // Sample immediately AFTER each large wheel zoom-out BEFORE waiting for new parent tiles!
  await page.mouse.move(720, 450);
  for (const target of [12.0, 8.0, 5.0, 3.0]) {
    const cur = Number(await mapCanvas.getAttribute('data-zoom'));
    // Fire a fast burst of zoom-out wheel ticks with zero sleep between ticks
    const steps = Math.max(1, Math.ceil(Math.abs(cur - target) / 1.4));
    const perStep = (cur - target) / steps;
    for (let i = 0; i < steps; i++) {
      await page.mouse.wheel(0, perStep / 0.0022);
    }
    // Check immediately — descendant coverage + pinned overview tiles must eliminate black pops!
    const midZoomSample = await sampleCanvasColors(page);
    expect(midZoomSample.nearBlack).toBe(0);
    expect(midZoomSample.uniqueBuckets).toBeGreaterThan(2);
  }
  await waitForTilesSettled(page, mapCanvas);

  // 3. Zoom back into z16 (now warm in GPU/IDB) and wait for debounced IDB flush to commit
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);

  // Verify IndexedDB tile & city cache persisted entries before reload
  await expect
    .poll(async () => {
      const stats = await countTileCacheEntries(page);
      return stats.tiles > 0 && stats.cities > 0;
    }, { timeout: 5_000 })
    .toBe(true);
  const cacheStats = await countTileCacheEntries(page);
  expect(cacheStats.tiles).toBeGreaterThan(0);
  expect(cacheStats.cities).toBeGreaterThan(0);

  // 4. Reload the page at z16 — both world cache and tile/city cache should restore cleanly & fast
  await page.reload();
  await waitForWorld(page);
  const tWarmStart = Date.now();
  await waitForTilesSettled(page, mapCanvas);
  const warmZ16SettleMs = Date.now() - tWarmStart;

  const reloadedZ16 = await sampleCanvasColors(page);
  expect(reloadedZ16.nearBlack).toBe(0);
  expect(reloadedZ16.uniqueBuckets).toBeGreaterThan(4);

  // Log metrics for visibility in Playwright output
  console.log(
    `[tile-perf] coldZoomToZ16=${coldZ16Ms}ms | warmReloadZ16Settle=${warmZ16SettleMs}ms | cachedTiles=${cacheStats.tiles} | cachedCities=${cacheStats.cities}`,
  );

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('single-pass cold reveal emits zero secondary transport stages and skips spatial-index pre-paint', async ({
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
  await page.waitForTimeout(1500);

  const marks = await page.evaluate(() =>
    performance.getEntriesByType('mark').map((m) => ({ name: m.name, t: m.startTime })),
  );
  const byName = new Map(marks.map((m) => [m.name, m.t]));
  expect(byName.has('fm:first-tiles')).toBe(true);
  // Single-pass invariant: no secondary post-reveal world completion or pre-paint spatial-index stage.
  expect(byName.has('fm:world-complete')).toBe(false);
  expect(byName.has('fm:stage:spatial-index:start')).toBe(false);
  expect(byName.has('fm:stage:transport-networks:start')).toBe(false);
  if (byName.has('fm:stage:routes-economies:end') && byName.has('fm:generated')) {
    expect(byName.get('fm:stage:routes-economies:end')!).toBeLessThanOrEqual(
      byName.get('fm:generated')!,
    );
  }
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
