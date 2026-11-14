import { expect, test } from '@playwright/test';

test('cartography studio: 32k cells, visual templates & dimensions, seed lock, units, transit overlays, hover inspector, and click-to-center URL reload persistence', async ({
  page,
}) => {
  test.setTimeout(150_000);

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

  // 1. Initial load with 32,000 cells, default style 'clean-atlas' ('Political Atlas'), template 'continents', aspect '16:9'
  const summary = page.getByTestId('world-summary');
  await expect(summary).toContainText('settlements', { timeout: 45_000 });
  await expect(summary).toHaveAttribute('data-cells', '32000');
  await expect(summary).toHaveAttribute('data-template', 'continents');
  await expect(summary).toHaveAttribute('data-aspect', '16:9');

  await expect(page.getByTestId('style-option-clean-atlas')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByTestId('style-option-clean-atlas')).toContainText('Political Atlas');

  // Mesh Detail slider is completely removed
  await expect(page.locator('[data-testid="cells-slider"]')).toHaveCount(0);

  // 2. Zero anonymous form controls (every input, select, textarea has explicit id and name)
  const missingFormAttrs = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, select, textarea'));
    return controls
      .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
      .map((el) => el.outerHTML);
  });
  expect(missingFormAttrs).toEqual([]);

  // 3. WebGL2 canvas rendered non-uniform cartographic pixels & enforces touch-action: none
  const mapCanvas = page.getByTestId('map-canvas');
  const touchAction = await mapCanvas.evaluate((el) => getComputedStyle(el).touchAction);
  expect(touchAction).toBe('none');

  await expect
    .poll(
      async () => {
        return await page.evaluate(() => {
          const canvas = document.querySelector(
            '[data-testid="map-canvas"]',
          ) as HTMLCanvasElement | null;
          if (!canvas) return 0;
          window.dispatchEvent(new Event('resize'));
          const gl = canvas.getContext('webgl2');
          if (!gl) return 0;
          const w = canvas.width;
          const h = canvas.height;
          const px = new Uint8Array(4);
          const uniqueColors = new Set<string>();
          for (let gx = 1; gx <= 7; gx++) {
            for (let gy = 1; gy <= 7; gy++) {
              const x = Math.floor((w * gx) / 8);
              const y = Math.floor((h * gy) / 8);
              gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
              uniqueColors.add(`${px[0]},${px[1]},${px[2]}`);
            }
          }
          return uniqueColors.size;
        });
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThan(2);

  // 4. Style theme buttons & overlays (including transit modes OFF by default)
  for (const styleId of [
    'clean-atlas',
    'fantasy-parchment',
    'hypsometric-relief',
    'biomes-climate',
  ]) {
    const btn = page.getByTestId(`style-option-${styleId}`);
    const labelText = (await btn.textContent()) ?? '';
    expect(labelText).not.toContain('FMG');
    await btn.click();
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByTestId('style-option-clean-atlas').click();

  const politiesCheckbox = page.getByTestId('overlay-toggle-polities');
  await expect(politiesCheckbox).toBeChecked();
  await politiesCheckbox.uncheck();
  await expect(politiesCheckbox).not.toBeChecked();
  await politiesCheckbox.check();
  await expect(politiesCheckbox).toBeChecked();

  const trainsCheckbox = page.getByTestId('overlay-toggle-trains');
  const airshipsCheckbox = page.getByTestId('overlay-toggle-airships');
  const teleportCheckbox = page.getByTestId('overlay-toggle-teleportation');
  await expect(trainsCheckbox).not.toBeChecked();
  await expect(airshipsCheckbox).not.toBeChecked();
  await expect(teleportCheckbox).not.toBeChecked();

  await trainsCheckbox.check();
  await expect(trainsCheckbox).toBeChecked();
  await trainsCheckbox.uncheck();
  await expect(trainsCheckbox).not.toBeChecked();

  // Structural layers are never exposed as checkboxes
  for (const structural of ['landmass', 'ocean', 'map-ocean', 'lakes', 'coastlines', 'map-frame']) {
    await expect(page.locator(`[data-testid="overlay-toggle-${structural}"]`)).toHaveCount(0);
  }

  // 5. Bottom-left HUD stack: FeatureInspector sits directly above ScaleHud, no Cell #, no z readout
  const inspector = page.getByTestId('feature-inspector');
  const scaleHud = page.getByTestId('scale-hud');
  await expect(inspector).toBeVisible();
  await expect(scaleHud).toBeVisible();

  await expect(page.getByTestId('metric-elevation')).toBeVisible();
  await expect(page.getByTestId('metric-temperature')).toBeVisible();
  await expect(page.getByTestId('metric-precipitation')).toBeVisible();

  const inspectorText = (await inspector.textContent()) ?? '';
  expect(inspectorText).not.toContain('Feature Inspector');
  expect(inspectorText).not.toContain('Cell #');

  const scaleHudText = (await scaleHud.textContent()) ?? '';
  expect(scaleHudText).not.toMatch(/\bz\d/);

  const leftDockBox = await page.getByTestId('left-dock').boundingBox();
  const inspectorBox = await inspector.boundingBox();
  const scaleBox = await scaleHud.boundingBox();
  expect(leftDockBox).not.toBeNull();
  expect(inspectorBox).not.toBeNull();
  expect(scaleBox).not.toBeNull();
  expect(leftDockBox!.y + leftDockBox!.height).toBeLessThanOrEqual(inspectorBox!.y + 2);
  expect(inspectorBox!.y + inspectorBox!.height).toBeLessThanOrEqual(scaleBox!.y + 2);

  // 6. Independent Unit Switches (Metric <-> Imperial, °C <-> °F)
  await expect(page.getByTestId('metric-elevation')).toContainText(' m');
  await expect(page.getByTestId('metric-temperature')).toContainText('°C');
  await expect(page.getByTestId('metric-precipitation')).toContainText(' mm/yr');
  await expect(page.getByTestId('map-width-readout')).toHaveText('3,200 km');

  await page.getByTestId('distance-unit-imperial').click();
  await expect(page.getByTestId('metric-elevation')).toContainText(' ft');
  await expect(page.getByTestId('metric-precipitation')).toContainText(' in/yr');
  await expect(page.getByTestId('map-width-readout')).toHaveText('1,988 mi');
  await expect(page.getByTestId('scale-bar-label')).toHaveText(/^\d+ (ft|mi)$/);

  await page.getByTestId('temp-unit-fahrenheit').click();
  await expect(page.getByTestId('metric-temperature')).toContainText('°F');

  await page.getByTestId('distance-unit-metric').click();
  await page.getByTestId('temp-unit-celsius').click();
  await expect(page.getByTestId('scale-bar-label')).toHaveText(/^\d+ (m|km)$/);

  // 7. ScaleHud mouse-move invariance across latitude sweep, then wheel zoom update
  const scaleLabel = page.getByTestId('scale-bar-label');
  const scaleRule = page.getByTestId('scale-bar-rule');
  const initialScaleText = (await scaleLabel.textContent())?.trim();
  const initialRuleWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
  expect(initialRuleWidth).toBeGreaterThanOrEqual(45);
  expect(initialRuleWidth).toBeLessThanOrEqual(120);

  await page.mouse.move(520, 140);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(780, 450);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(960, 760);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  expect(await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(initialRuleWidth);

  await page.mouse.move(760, 450);
  await page.mouse.wheel(0, -650);
  await expect
    .poll(async () => {
      const nextText = (await scaleLabel.textContent())?.trim();
      const nextWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
      return nextText !== initialScaleText || nextWidth !== initialRuleWidth;
    })
    .toBe(true);

  // 8. Hover & Click-to-Center on a capital settlement + URL ?lat=&lon=&z= reload persistence
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  let capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  let capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (capX < 364 || capX > 1400 || capY < 30 || capY > 840) {
    const panDx = Math.max(-520, Math.min(520, 880 - capX));
    const panDy = Math.max(-360, Math.min(360, 450 - capY));
    await page.mouse.move(760, 450);
    await page.mouse.down();
    await page.mouse.move(760 + panDx, 450 + panDy, { steps: 5 });
    await page.mouse.up();
    capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
    capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  }

  await page.mouse.move(capX, capY);
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await expect(inspector).toContainText('Wards');
  await expect(inspector).toContainText('Institutions');

  const zoomBeforeClick = await mapCanvas.getAttribute('data-zoom');
  await mapCanvas.click({ position: { x: capX, y: capY } });

  await expect.poll(() => page.url()).toContain('lat=');
  await expect.poll(() => page.url()).toContain('lon=');
  await expect.poll(() => page.url()).toContain('z=');

  const bookmarkedLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const bookmarkedLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  const bookmarkedZoom = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(bookmarkedZoom).toBeCloseTo(Number(zoomBeforeClick), 2);

  // Reload page and verify camera restores exact centered cell & zoom instead of fitBounds
  await page.reload();
  await expect(summary).toContainText('settlements', { timeout: 45_000 });
  const restoredLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const restoredLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  const restoredZoom = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(restoredLon).toBeCloseTo(bookmarkedLon, 3);
  expect(restoredLat).toBeCloseTo(bookmarkedLat, 3);
  expect(restoredZoom).toBeCloseTo(bookmarkedZoom, 1);

  // 9. Collapsible left-dock panels
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('overlay-toggle-trains')).toHaveCount(0);
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');

  // 10. Seed Lock + New Map
  const seedInput = page.getByTestId('seed-input');
  const seedLockBtn = page.getByTestId('seed-lock-button');
  await expect(seedInput).toHaveValue('2026');
  await seedLockBtn.click();
  await expect(seedLockBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(seedInput).toBeDisabled();

  await page.getByTestId('new-map-button').click();
  await expect(seedInput).toHaveValue('2026');
  await expect(summary).toHaveAttribute('data-seed', '2026', { timeout: 45_000 });

  await seedLockBtn.click();
  await expect(seedLockBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(seedInput).toBeEnabled();
  await page.getByTestId('new-map-button').click();
  await expect(seedInput).not.toHaveValue('2026');
  const rolledSeed = await seedInput.inputValue();
  await expect(summary).toHaveAttribute('data-seed', rolledSeed, { timeout: 45_000 });

  // 11. Visual Format Cards + Portrait/Landscape Toggle + Visual Template Picker (all 14 templates)
  await page.getByTestId('orientation-portrait').click();
  await expect(summary).toHaveAttribute('data-aspect', '9:16', { timeout: 45_000 });

  await page.getByTestId('format-card-a4').click();
  await expect(summary).toHaveAttribute('data-aspect', 'a4-portrait', { timeout: 45_000 });

  await page.getByTestId('template-picker-trigger').click();
  const listbox = page.getByTestId('template-picker-listbox');
  await expect(listbox).toBeVisible();
  for (const tpl of [
    'continents',
    'old-world',
    'pangea',
    'archipelago',
    'shattered',
    'fractious',
    'mediterranean',
    'peninsula',
    'isthmus',
    'high-island',
    'low-island',
    'volcano',
    'atoll',
    'taklamakan',
  ]) {
    await expect(page.getByTestId(`template-option-${tpl}`)).toBeVisible();
  }
  await page.getByTestId('template-option-mediterranean').click();
  await expect(summary).toHaveAttribute('data-template', 'mediterranean', { timeout: 45_000 });

  // 12. Zero uncaught page errors and zero console errors throughout session
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
