import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { regenerate, waitForWorld, WORLD_READY_TIMEOUT } from './helpers.js';

test.describe.configure({ timeout: 420_000 });

async function saveShot(page: Page, name: string): Promise<void> {
  const dir = process.env.CITY_SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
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
    const clampedStep = Math.max(-1.5, Math.min(1.5, diff));
    const dy = -clampedStep / 0.0022;
    await page.mouse.wheel(0, dy);
    await page.waitForTimeout(100);
  }
  const settled = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(Math.abs(settled - targetZoom)).toBeLessThanOrEqual(0.5);
}

async function waitForTilesSettled(page: Page, mapCanvas: Locator): Promise<void> {
  await page.waitForTimeout(200);
  await expect(mapCanvas).toHaveAttribute('data-pending-tiles', '0', { timeout: 30_000 });
  await page.waitForTimeout(200);
}

async function centerCapital(page: Page, mapCanvas: Locator): Promise<void> {
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  let capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  let capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (capX < 370 || capX > 1400 || capY < 30 || capY > 830) {
    const panDx = Math.max(-520, Math.min(520, 880 - capX));
    const panDy = Math.max(-360, Math.min(360, 450 - capY));
    await page.mouse.move(760, 450);
    await page.mouse.down();
    await page.mouse.move(760 + panDx, 450 + panDy, { steps: 5 });
    await page.mouse.up();
    capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
    capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  }

  // A click on the capital centres it and opens the inspector on it.
  await mapCanvas.click({ position: { x: capX, y: capY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('settlement-culture-style')).toBeVisible();
  await page.waitForTimeout(300);
}

async function clickUntilStreetFocus(page: Page): Promise<void> {
  const streetFocus = page.getByTestId('inspector-street-focus');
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
    // The inspector opens by the place clicked: closed first, so the next click lands on the map.
    const close = page.getByTestId('inspector-close');
    if (await close.isVisible()) await close.click();
    await page.mouse.click(x, y);
    try {
      await streetFocus.waitFor({ state: 'visible', timeout: 1200 });
      return;
    } catch {
      // keep sweeping nearby blocks/wards
    }
  }
  await expect(streetFocus).toBeVisible({ timeout: 3000 });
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
      if (locUrl.includes('fonts.googleapis.com') || locUrl.includes('fonts.gstatic.com')) {
        return;
      }
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('/');
  await waitForWorld(page);

  const mapCanvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const toggleAtlasBtn = page.getByTestId('toggle-generator-panel');

  // 1. Center default world capital and collapse World Atlas for clear viewport
  await centerCapital(page, mapCanvas);
  const styleText1 = ((await page.getByTestId('settlement-culture-style').textContent()) ?? '').trim();
  expect(styleText1.length).toBeGreaterThan(2);
  await page.getByTestId('inspector-close').click();

  if ((await toggleAtlasBtn.getAttribute('aria-expanded')) === 'true') {
    await toggleAtlasBtn.click();
    await expect(toggleAtlasBtn).toHaveAttribute('aria-expanded', 'false');
  }

  // 2. Macro z8 check (no brown blob)
  await zoomCenterTo(page, mapCanvas, 8.0);
  await waitForTilesSettled(page, mapCanvas);
  await saveShot(page, 'city-z8-political.png');

  // 3. Transitional z12 check (city ground/streets/walls/landmarks emerging, burg dot fading)
  await zoomCenterTo(page, mapCanvas, 12.0);
  await waitForTilesSettled(page, mapCanvas);
  await saveShot(page, 'city-z12-political.png');

  // 4. Street-level z16 check (buildings, outlines, walls, micro-labels & inspector street focus)
  await zoomCenterTo(page, mapCanvas, 16.0);
  await waitForTilesSettled(page, mapCanvas);
  await clickUntilStreetFocus(page);
  await expect(inspector.getByTestId('settlement-culture-style')).toHaveText(styleText1);
  await saveShot(page, 'city-z16-political.png');

  // Verify WebGL center region at z16 contains varied architectural pixels (not one uniform brown polygon)
  const centerColorVariety = await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="map-canvas"]') as HTMLCanvasElement | null;
    if (!canvas) return 0;
    window.dispatchEvent(new Event('resize'));
    const gl = canvas.getContext('webgl2');
    if (!gl) return 0;
    const cx = Math.floor(canvas.width * 0.5);
    const cy = Math.floor(canvas.height * 0.5);
    const px = new Uint8Array(4);
    const colors = new Set<string>();
    for (let dx = -180; dx <= 180; dx += 30) {
      for (let dy = -180; dy <= 180; dy += 30) {
        gl.readPixels(cx + dx, cy + dy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        const [r = 0, g = 0, b = 0] = px;
        colors.add(`${r >> 3},${g >> 3},${b >> 3}`);
      }
    }
    return colors.size;
  });
  expect(centerColorVariety).toBeGreaterThan(4);

  // 5. Fine detail z18 check
  await zoomCenterTo(page, mapCanvas, 18.0);
  await waitForTilesSettled(page, mapCanvas);
  await saveShot(page, 'city-z18-political.png');

  // 6. Fantasy Parchment theme check at z16 + City Labels overlay toggle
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
  await page.waitForTimeout(500);
  await saveShot(page, 'city-z16-parchment.png');

  // 7. Second seed (777) in Political theme to inspect another cultural architectural style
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

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
