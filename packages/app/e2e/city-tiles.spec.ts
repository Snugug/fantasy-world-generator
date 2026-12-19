import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { regenerate, waitForWorld, WORLD_READY_TIMEOUT } from './helpers.js';

test.describe.configure({ timeout: 240_000 });

async function saveShot(page: Page, name: string): Promise<void> {
  const dir = process.env.CITY_SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(dir, name) });
}

async function zoomCenterTo(page: Page, mapCanvas: Locator, targetZoom: number): Promise<void> {
  // The wheel must reach the map, not an inspector left open by the place last clicked.
  const close = page.getByTestId('inspector-close');
  if (await close.isVisible()) await close.click();
  await page.mouse.move(720, 450);
  for (let step = 0; step < 28; step++) {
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
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => r())));
}

async function centerCapital(page: Page, mapCanvas: Locator): Promise<void> {
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  // Drag the capital cleanly to screen center (720, 450) so subsequent zooms land on its fabric.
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
  // Click the capital to open its inspector (without recentering the camera).
  await mapCanvas.click({ position: { x: capX, y: capY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('settlement-culture-style')).toBeVisible();
  await page.waitForTimeout(300);
}

async function clickUntilStreetFocus(page: Page): Promise<void> {
  const mapCanvas = page.getByTestId('map-canvas');
  const streetFocus = page.getByTestId('inspector-street-focus');
  // Sweep for a visible quarter or landmark label (verifies cursor changes to pointer and click opens street focus)
  for (let y = 140; y <= 760; y += 32) {
    for (let x = 220; x <= 1220; x += 44) {
      await page.mouse.move(x, y);
      const hovered = await mapCanvas.getAttribute('data-hovered-label');
      if (hovered?.startsWith('ward-') || hovered?.startsWith('landmark-')) {
        const close = page.getByTestId('inspector-close');
        if (await close.isVisible()) await close.click();
        await page.mouse.click(x, y);
        await expect(streetFocus).toBeVisible({ timeout: 5000 });
        return;
      }
    }
  }
  const offsets: Array<[number, number]> = [
    [720, 450],
    [755, 450],
    [685, 450],
    [720, 415],
    [720, 485],
    [775, 475],
    [665, 425],
    [810, 450],
    [630, 450],
    [720, 520],
  ];
  for (const [x, y] of offsets) {
    const close = page.getByTestId('inspector-close');
    if (await close.isVisible()) await close.click();
    await page.mouse.click(x, y);
    try {
      await streetFocus.waitFor({ state: 'visible', timeout: 1200 });
      return;
    } catch {
      // keep sweeping nearby buildings/landmarks
    }
  }
  await expect(streetFocus).toBeVisible({ timeout: 3000 });
}

async function measureCenterColorVariety(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="map-canvas"]') as HTMLCanvasElement | null;
    if (!canvas) return 0;
    window.dispatchEvent(new Event('resize'));
    const gl = canvas.getContext('webgl2');
    if (!gl) return 0;
    const cx = Math.floor(canvas.width * 0.5);
    const cy = Math.floor(canvas.height * 0.5);
    const x0 = Math.max(0, cx - 180);
    const y0 = Math.max(0, cy - 180);
    const rw = Math.min(361, canvas.width - x0);
    const rh = Math.min(361, canvas.height - y0);
    const buf = new Uint8Array(rw * rh * 4);
    gl.readPixels(x0, y0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const colors = new Set<string>();
    for (let dy = 0; dy < rh; dy += 30) {
      for (let dx = 0; dx < rw; dx += 30) {
        const off = (dy * rw + dx) * 4;
        colors.add(`${buf[off]! >> 3},${buf[off + 1]! >> 3},${buf[off + 2]! >> 3}`);
      }
    }
    return colors.size;
  });
}

async function verifyParchmentAndCityLabels(page: Page, mapCanvas: Locator): Promise<void> {
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await toggleStyleBtn.click();
  const parchmentBtn = page.getByTestId('style-option-fantasy-parchment');
  await parchmentBtn.click();
  await expect(parchmentBtn).toHaveAttribute('aria-pressed', 'true');

  const cityLabelsToggle = page.getByTestId('overlay-toggle-city-labels');
  await expect(cityLabelsToggle).toHaveAttribute('aria-pressed', 'true');
  await cityLabelsToggle.click();
  await expect(cityLabelsToggle).toHaveAttribute('aria-pressed', 'false');
  await cityLabelsToggle.click();
  await expect(cityLabelsToggle).toHaveAttribute('aria-pressed', 'true');

  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  await saveShot(page, 'city-z16-parchment.png');
}

async function captureSeed777ShotsIfRequested(page: Page, mapCanvas: Locator): Promise<void> {
  if (!process.env.CITY_SCREENSHOT_DIR) return;
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  const toggleAtlasBtn = page.getByTestId('toggle-generator-panel');
  await toggleStyleBtn.click();
  await page.getByTestId('style-option-clean-atlas').click();
  await toggleStyleBtn.click();

  await toggleAtlasBtn.click();
  await page.getByTestId('atlas-tab-geography').click();
  const seedInput = page.getByTestId('seed-input');
  await regenerate(
    page,
    async () => {
      await seedInput.fill('777');
      await seedInput.press('Enter');
    },
    WORLD_READY_TIMEOUT,
  );

  await centerCapital(page, mapCanvas);
  if ((await toggleAtlasBtn.getAttribute('aria-expanded')) === 'true') {
    await toggleAtlasBtn.click();
  }
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  await clickUntilStreetFocus(page);
  await saveShot(page, 'city-z16-seed2-political.png');
}

test('street-level city tiles: removes brown blob, renders progressive z8->z12->z16->z18 architectural fabric & themes, and supports street hit-testing', async ({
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
  const inspector = page.getByTestId('feature-inspector');
  const toggleAtlasBtn = page.getByTestId('toggle-generator-panel');

  await centerCapital(page, mapCanvas);
  const styleText1 = ((await page.getByTestId('settlement-culture-style').textContent()) ?? '').trim();
  expect(styleText1.length).toBeGreaterThan(2);
  await page.getByTestId('inspector-close').click();
  if ((await toggleAtlasBtn.getAttribute('aria-expanded')) === 'true') {
    await toggleAtlasBtn.click();
    await expect(toggleAtlasBtn).toHaveAttribute('aria-expanded', 'false');
  }

  for (const [zoom, shot] of [[8.0, 'city-z8-political.png'], [12.0, 'city-z12-political.png']] as const) {
    await zoomCenterTo(page, mapCanvas, zoom);
    await waitForTilesSettled(page, mapCanvas);
    await saveShot(page, shot);
  }

  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  await clickUntilStreetFocus(page);
  await expect(inspector.getByTestId('inspector-breadcrumbs')).toBeVisible();
  await expect(inspector.getByTestId('inspector-settlement')).toHaveCount(0);
  await saveShot(page, 'city-z16-political.png');
  expect(await measureCenterColorVariety(page)).toBeGreaterThan(4);

  await zoomCenterTo(page, mapCanvas, 18.0);
  await waitForTilesSettled(page, mapCanvas);
  await saveShot(page, 'city-z18-political.png');

  await verifyParchmentAndCityLabels(page, mapCanvas);
  await captureSeed777ShotsIfRequested(page, mapCanvas);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
