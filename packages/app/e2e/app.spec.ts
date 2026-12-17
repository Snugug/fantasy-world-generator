import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { applySettings, latestCachedWorldTimestamp, regenerate, waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

async function expectNoAnonymousFormControls(page: Page): Promise<void> {
  const missingFormAttrs = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, select, textarea'));
    return controls
      .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
      .map((el) => el.outerHTML);
  });
  expect(missingFormAttrs).toEqual([]);
}

test('cartography studio: 32k cells, hypsometric template previews, compact FMG atlas & bottom-right layers, non-destructive scale/climate/rotate, zero hover layout shift, and IndexedDB session persistence', async ({
  page,
}) => {
  test.setTimeout(600_000);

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

  // 1. Initial load: 32,000 cells, default 'continents' 16:9, NO Rebuild button, NO cells slider
  const summary = page.getByTestId('world-summary');
  await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  // Realm/settlement/river counts identify "the same world" across non-destructive edits.
  const worldCounts = async () =>
    (
      await Promise.all(
        ['data-polities', 'data-settlements', 'data-rivers'].map((a) => summary.getAttribute(a)),
      )
    ).join(',');
  await expect(summary).toHaveAttribute('data-cells', '32000');
  await expect(summary).toHaveAttribute('data-template', 'continents');
  await expect(summary).toHaveAttribute('data-aspect', '16:9');

  await expect(page.locator('[data-testid="generate-button"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="cells-slider"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="orientation-landscape"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="orientation-portrait"]')).toHaveCount(0);
  await expect(page.getByTestId('rotate-map-button')).toBeVisible();

  // 2. Style & Overlays starts collapsed as a compact icon-only button in the bottom-right corner
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  const collapsedLayersBox = await toggleStyleBtn.boundingBox();
  expect(collapsedLayersBox).not.toBeNull();
  expect(collapsedLayersBox!.x).toBeGreaterThan(1350);
  expect(collapsedLayersBox!.y).toBeGreaterThan(830);
  expect(collapsedLayersBox!.width).toBeLessThanOrEqual(46);
  expect(collapsedLayersBox!.height).toBeLessThanOrEqual(46);

  // World Atlas collapses to a compact FMG-sized icon button in top-left corner and re-expands
  const toggleAtlasBtn = page.getByTestId('toggle-generator-panel');
  await expect(toggleAtlasBtn).toHaveAttribute('aria-expanded', 'true');
  await toggleAtlasBtn.click();
  await expect(toggleAtlasBtn).toHaveAttribute('aria-expanded', 'false');
  const collapsedAtlasBox = await toggleAtlasBtn.boundingBox();
  expect(collapsedAtlasBox).not.toBeNull();
  expect(collapsedAtlasBox!.x).toBeLessThan(60);
  expect(collapsedAtlasBox!.y).toBeLessThan(60);
  expect(collapsedAtlasBox!.width).toBeLessThanOrEqual(46);
  expect(collapsedAtlasBox!.height).toBeLessThanOrEqual(46);
  await toggleAtlasBtn.click();
  await expect(toggleAtlasBtn).toHaveAttribute('aria-expanded', 'true');

  // Open Style & Overlays in bottom-right dock to verify styles, units, and overlays
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');

  await expect(page.getByTestId('style-option-clean-atlas')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByTestId('style-option-clean-atlas')).toContainText('Political');
  // Units live in the Atlas Units tab, no longer in Style & Layers
  await expect(page.locator('#style-panel-body').getByTestId('distance-unit-metric')).toHaveCount(0);

  // 3. Zero anonymous form controls (every input, select, textarea has explicit id and name)
  await expectNoAnonymousFormControls(page);

  // 4. WebGL2 canvas rendered non-uniform cartographic pixels & enforces touch-action: none
  const mapCanvas = page.getByTestId('map-canvas');
  // The loading overlay stays up until the first tiles render.
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: 90_000 });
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
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          const uniqueColors = new Set<string>();
          for (let gx = 1; gx <= 7; gx++) {
            for (let gy = 1; gy <= 7; gy++) {
              const x = Math.floor((w * gx) / 8);
              const y = Math.floor((h * gy) / 8);
              const off = (y * w + x) * 4;
              uniqueColors.add(`${buf[off]},${buf[off + 1]},${buf[off + 2]}`);
            }
          }
          return uniqueColors.size;
        });
      },
      // Swiftshader can keep the main thread busy for tens of seconds after the first tiles render.
      { timeout: 90_000 },
    )
    .toBeGreaterThan(2);

  // 5. Style theme buttons & overlays (rivers & lakes are structural, NEVER toggleable!)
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

  const politiesPill = page.getByTestId('overlay-toggle-polities');
  await expect(politiesPill).toHaveAttribute('aria-pressed', 'true');
  await politiesPill.click();
  await expect(politiesPill).toHaveAttribute('aria-pressed', 'false');
  await politiesPill.click();
  await expect(politiesPill).toHaveAttribute('aria-pressed', 'true');

  const trainsPill = page.getByTestId('overlay-toggle-trains');
  const trainRoutesPill = page.getByTestId('overlay-toggle-train-routes');
  const airshipsPill = page.getByTestId('overlay-toggle-airships');
  const teleportPill = page.getByTestId('overlay-toggle-teleportation');
  await expect(trainsPill).toHaveAttribute('aria-pressed', 'true');
  await expect(trainRoutesPill).toHaveAttribute('aria-pressed', 'false');
  await expect(airshipsPill).toHaveAttribute('aria-pressed', 'false');
  await expect(teleportPill).toHaveAttribute('aria-pressed', 'false');

  await trainsPill.click();
  await expect(trainsPill).toHaveAttribute('aria-pressed', 'false');
  await trainsPill.click();
  await airshipsPill.click();
  await teleportPill.click();
  await expect(trainsPill).toHaveAttribute('aria-pressed', 'true');
  await expect(airshipsPill).toHaveAttribute('aria-pressed', 'true');
  await expect(teleportPill).toHaveAttribute('aria-pressed', 'true');

  for (const structural of [
    'rivers',
    'landmass',
    'ocean',
    'map-ocean',
    'lakes',
    'coastlines',
    'map-frame',
  ]) {
    await expect(page.locator(`[data-testid="overlay-toggle-${structural}"]`)).toHaveCount(0);
  }

  // 6. The inspector (owner, 2026-11-25) is closed until a place on the map is clicked, then opens
  // as a popover by that place; its close button stays put while its content scrolls.
  const inspector = page.getByTestId('feature-inspector');
  const scaleHud = page.getByTestId('scale-hud');
  await expect(scaleHud).toBeVisible();
  await expect(inspector).toBeHidden();

  await mapCanvas.click({ position: { x: 900, y: 460 } });
  await expect(inspector).toBeVisible();
  expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(true);
  await expect(page.getByTestId('metric-elevation')).toBeVisible();
  await expect(page.getByTestId('metric-temperature')).toBeVisible();
  await expect(page.getByTestId('metric-precipitation')).toBeVisible();
  const inspectorText = (await inspector.textContent()) ?? '';
  expect(inspectorText).not.toMatch(/\((monarchy|republic|theocracy|oligarchy|tribal|federation|empire)\)/i);
  expect(inspectorText).not.toContain('Cell #');
  expect(inspectorText).not.toContain('Continental Shelf');
  expect(inspectorText).not.toContain('Open Waters');
  expect(inspectorText).not.toContain('At this point');
  // It does not sit on the scale bar.
  const inspectorBox = (await inspector.boundingBox())!;
  const scaleBox = (await scaleHud.boundingBox())!;
  expect(
    inspectorBox.x + inspectorBox.width <= scaleBox.x ||
      inspectorBox.x >= scaleBox.x + scaleBox.width ||
      inspectorBox.y + inspectorBox.height <= scaleBox.y ||
      inspectorBox.y >= scaleBox.y + scaleBox.height,
  ).toBe(true);

  await trainsPill.click();
  await airshipsPill.click();
  await teleportPill.click();

  // 7. Independent Unit Switches (Metric <-> Imperial, °C <-> °F)
  await expect(page.getByTestId('metric-elevation')).toContainText(' m');
  await expect(page.getByTestId('metric-temperature')).toContainText('°C');
  await expect(page.getByTestId('metric-precipitation')).toContainText(' mm/yr');
  await expect(page.getByTestId('map-width-readout')).toHaveText('6,400 km');
  await expect(page.getByTestId('map-width-slider')).toHaveCount(0);

  await page.getByTestId('atlas-tab-units').click();
  await page.getByTestId('distance-unit-imperial').click();
  await expect(page.getByTestId('metric-elevation')).toContainText(' ft');
  await expect(page.getByTestId('metric-precipitation')).toContainText(' in/yr');
  await expect(page.getByTestId('scale-bar-label')).toHaveText(/^\d+ (ft|mi)$/);

  await page.getByTestId('temp-unit-fahrenheit').click();
  await expect(page.getByTestId('metric-temperature')).toContainText('°F');

  // The map width readout lives in the Geography tab.
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('map-width-readout')).toHaveText('3,977 mi');

  await page.getByTestId('atlas-tab-units').click();
  await page.getByTestId('distance-unit-metric').click();
  await page.getByTestId('temp-unit-celsius').click();
  await expect(page.getByTestId('scale-bar-label')).toHaveText(/^\d+ (m|km)$/);
  await page.getByTestId('atlas-tab-geography').click();

  // Collapse Style & Overlays back to bottom-right Layers button
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');

  await page.getByTestId('inspector-close').click();
  await expect(inspector).toBeHidden();

  // 8. Click-to-Inspect without recentering on a capital settlement + IndexedDB camera reload persistence
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  const capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  const capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (capX < 370 || capX > 1400 || capY < 30 || capY > 830) {
    const panDx = Math.max(-520, Math.min(520, 880 - capX));
    const panDy = Math.max(-360, Math.min(360, 450 - capY));
    await page.mouse.move(760, 450);
    await page.mouse.down();
    await page.mouse.move(760 + panDx, 450 + panDy, { steps: 5 });
    await page.mouse.up();
  }

  // A click on the capital's name (wherever the label placement drew it) inspects the capital
  // without moving the camera.
  await expect(mapCanvas).toHaveAttribute('data-capital-name-screen-x', /.+/);
  const nameX = Number(await mapCanvas.getAttribute('data-capital-name-screen-x'));
  const nameY = Number(await mapCanvas.getAttribute('data-capital-name-screen-y'));
  const lonBeforeClick = Number(await mapCanvas.getAttribute('data-center-lon'));
  const latBeforeClick = Number(await mapCanvas.getAttribute('data-center-lat'));
  const zoomBeforeClick = await mapCanvas.getAttribute('data-zoom');
  await mapCanvas.click({ position: { x: nameX, y: nameY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('inspector-wards')).toBeVisible();
  await expect(page.getByTestId('inspector-institutions')).toBeVisible();
  expect(Number(await mapCanvas.getAttribute('data-center-lon'))).toBeCloseTo(lonBeforeClick, 4);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeCloseTo(latBeforeClick, 4);
  // The close button stays where it is while the content scrolls under it.
  const closeBtn = page.getByTestId('inspector-close');
  const closeBefore = (await closeBtn.boundingBox())!;
  await inspector.locator('.inspector-body').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect((await closeBtn.boundingBox())!.y).toBeCloseTo(closeBefore.y, 0);
  // Navigate via settlement breadcrumbs: open intermediate locations popover to Province & Realm.
  const ellipsisBtn = page.getByTestId('inspector-crumb-ellipsis');
  if ((await ellipsisBtn.count()) > 0) {
    await ellipsisBtn.click();
    const crumbPopover = page.getByTestId('inspector-crumb-popover');
    await expect(crumbPopover).toBeVisible();
    await crumbPopover.getByRole('button').first().click();
    await expect(page.getByTestId('inspector-territory')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('inspector-territory-biomes')).toBeVisible();
    await expect(page.getByTestId('inspector-trade')).toHaveCount(0);
  }
  await closeBtn.click();
  await expect(inspector).toBeHidden();

  // Pan slightly to test IndexedDB camera persistence across reload
  await page.mouse.move(760, 450);
  await page.mouse.down();
  await page.mouse.move(680, 410, { steps: 5 });
  await page.mouse.up();
  const bookmarkedLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const bookmarkedLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  const bookmarkedZoom = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(bookmarkedZoom).toBeCloseTo(Number(zoomBeforeClick), 2);

  // Let the 250ms debounced save land before reloading.
  await page.waitForTimeout(400);
  await page.reload();
  await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  expect(Number(await mapCanvas.getAttribute('data-center-lon'))).toBeCloseTo(bookmarkedLon, 3);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeCloseTo(bookmarkedLat, 3);
  expect(Number(await mapCanvas.getAttribute('data-zoom'))).toBeCloseTo(bookmarkedZoom, 1);

  // 9. Non-destructive Climate (including Southern Hemisphere!), Regime, and 90° CW Rotate
  await page.getByTestId('atlas-tab-geography').click();
  const initialCounts = await worldCounts();
  expect(initialCounts).toMatch(/^\d+,\d+,\d+$/);
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  // A change waits for Regenerate, shown by the button's dot.
  await page.waitForTimeout(300);
  await expect(summary).not.toHaveAttribute('data-climate', 'subarctic');
  await expect(page.getByTestId('regenerate-dot')).toBeVisible();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-climate', 'subarctic', { timeout: 25_000 });
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);
  expect(await worldCounts()).toBe(initialCounts);

  await page.getByTestId('climate-band-select').selectOption('temperate-south');
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-climate', 'temperate-south', { timeout: 25_000 });
  expect(await worldCounts()).toBe(initialCounts);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeLessThan(-20);

  const tsBeforeTemp = await latestCachedWorldTimestamp(page);
  await regenerate(page, () => page.getByTestId('temp-offset-select').selectOption('-5').then(() => {}));
  expect(await worldCounts()).toBe(initialCounts);
  await expect.poll(() => latestCachedWorldTimestamp(page), { timeout: 10_000 }).toBeGreaterThan(tsBeforeTemp);
  await page.reload();
  await waitForWorld(page);
  await expect(page.getByTestId('temp-offset-select')).toHaveValue('-5');
  await expect(summary).toHaveAttribute('data-climate', 'temperate-south');
  // The reload opens the cached climate-edited world, so it is the same world as before the reload.
  expect(await worldCounts()).toBe(initialCounts);

  const tsBeforeRotate = await latestCachedWorldTimestamp(page);
  await page.getByTestId('rotate-map-button').click();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-aspect', '9:16', { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-rotation', '1');

  // Rotate fits the camera to the rotated bounds and saves it; a reload restores that fit and exact world.
  await waitForWorld(page);
  const rotatedCounts = await worldCounts();
  expect(rotatedCounts).toMatch(/^\d+,\d+,\d+$/);
  expect(rotatedCounts.split(',').slice(0, 2)).toEqual(initialCounts.split(',').slice(0, 2));
  await expect
    .poll(async () => Number(await mapCanvas.getAttribute('data-center-lat')))
    .not.toBeNaN();
  const rotatedLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const rotatedLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  await expect.poll(() => latestCachedWorldTimestamp(page), { timeout: 10_000 }).toBeGreaterThan(tsBeforeRotate);
  await page.reload();
  await waitForWorld(page);
  await expect(summary).toHaveAttribute('data-rotation', '1');
  expect(await worldCounts()).toBe(rotatedCounts);
  expect(Number(await mapCanvas.getAttribute('data-center-lon'))).toBeCloseTo(rotatedLon, 3);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeCloseTo(rotatedLat, 3);

  // 10. Dice rolls a random seed, format & zero-layout-shift TemplatePicker (all 14 hypsometric previews), applied on Regenerate
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('seed-lock-button')).toHaveCount(0);
  const seedInput = page.getByTestId('seed-input');
  await expect(seedInput).toHaveValue('2026');

  await page.getByTestId('randomize-seed').click();
  await expect(seedInput).not.toHaveValue('2026');
  const rolledSeed = await seedInput.inputValue();
  await expect(page.getByTestId('regenerate')).toHaveAttribute('data-needed', 'true');

  // 11. Zero-layout-shift Top-Layer TemplatePicker popover + hypsometric previews for all 14 templates
  await page.getByTestId('format-card-a4').click();

  const dockBoxBeforePicker = await page.getByTestId('left-dock').boundingBox();
  const fmtBoxBeforePicker = await page.getByTestId('format-card-a4').boundingBox();
  expect(dockBoxBeforePicker).not.toBeNull();
  expect(fmtBoxBeforePicker).not.toBeNull();

  await page.getByTestId('template-picker-trigger').click();
  const listbox = page.getByTestId('template-picker-listbox');
  await expect(listbox).toBeVisible();

  const dockBoxDuringPicker = await page.getByTestId('left-dock').boundingBox();
  const fmtBoxDuringPicker = await page.getByTestId('format-card-a4').boundingBox();
  expect(dockBoxDuringPicker).not.toBeNull();
  expect(fmtBoxDuringPicker).not.toBeNull();
  expect(Math.abs(dockBoxDuringPicker!.height - dockBoxBeforePicker!.height)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(fmtBoxDuringPicker!.y - fmtBoxBeforePicker!.y)).toBeLessThanOrEqual(0.5);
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
    const previewImg = page.getByTestId(`template-preview-${tpl}`);
    await expect(previewImg).toBeVisible();
    // Previews render lazily in idle time; wait for the image to load before checking size.
    await expect
      .poll(() => previewImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    const dims = await previewImg.evaluate((el) => {
      const img = el as HTMLImageElement;
      return { w: img.naturalWidth, h: img.naturalHeight };
    });
    expect(dims).toEqual({ w: 96, h: 54 });
  }
  await page.getByTestId('template-option-atoll').click();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-seed', rolledSeed, { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-aspect', 'a4-portrait', { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-template', 'atoll', { timeout: 90_000 });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: 90_000 });

  // 12. Zoom + pan + hover over landmass never misreports "Ocean"
  await page.mouse.move(760, 460);
  await page.mouse.wheel(0, -450);
  await page.mouse.down();
  await page.mouse.move(680, 420, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => Number(await mapCanvas.getAttribute('data-capital-screen-x')))
    .not.toBeNaN();
  const postZoomCapX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  const postZoomCapY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (
    postZoomCapX > 360 &&
    postZoomCapX < 1400 &&
    postZoomCapY > 50 &&
    postZoomCapY < 850
  ) {
    await mapCanvas.click({ position: { x: postZoomCapX, y: postZoomCapY } });
    await expect(inspector.getByTestId('inspector-biome')).not.toHaveText('Ocean');
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
  }

  // 13. Top-right Biome Guide info button (38×38px) & corner-expanding panel
  const biomeInfoBtn = page.getByTestId('biome-info-button');
  await expect(biomeInfoBtn).toBeVisible();
  const infoBtnBox = await biomeInfoBtn.boundingBox();
  expect(infoBtnBox).not.toBeNull();
  expect(infoBtnBox!.width).toBeCloseTo(38, 1);
  expect(infoBtnBox!.height).toBeCloseTo(38, 1);
  expect(infoBtnBox!.x + infoBtnBox!.width).toBeGreaterThanOrEqual(1410);
  expect(infoBtnBox!.y).toBeLessThanOrEqual(24);

  const hudBeforeInfo = await page.getByTestId('bottom-left-hud').boundingBox();
  await biomeInfoBtn.click();
  const biomePopover = page.getByTestId('biome-info-popover');
  await expect(biomePopover).toBeVisible();
  const hudDuringInfo = await page.getByTestId('bottom-left-hud').boundingBox();
  expect(Math.abs(hudDuringInfo!.y - hudBeforeInfo!.y)).toBeLessThanOrEqual(0.5);

  for (const biomeId of [
    'ocean',
    'lake',
    'ice',
    'tundra',
    'boreal-forest',
    'temperate-rainforest',
    'temperate-deciduous-forest',
    'temperate-grassland',
    'mediterranean-scrub',
    'desert',
    'savanna',
    'tropical-seasonal-forest',
    'tropical-rainforest',
    'wetland',
    'alpine',
  ]) {
    await expect(page.getByTestId(`biome-guide-item-${biomeId}`)).toBeVisible();
  }
  await biomeInfoBtn.click();
  await expect(biomePopover).toBeHidden();

  // 14. Zero uncaught page errors and zero console errors throughout session
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
  expect(new URL(page.url()).search).toBe('');
});

test('atlas tabs switch by click and keyboard and persist across reload', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  // The studio is inert behind the modal loading overlay; focus only lands once it is gone.
  await waitForWorld(page);
  const geo = page.getByTestId('atlas-tab-geography');
  await expect(geo).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('seed-input')).toBeVisible();
  await expect(page.getByTestId('new-world')).toBeVisible();
  await geo.focus();
  await expect(geo).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('atlas-tab-realms')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('atlas-tab-realms')).toBeFocused();
  await page.getByTestId('atlas-tab-units').click();
  await expect(page.getByTestId('distance-unit-metric')).toBeVisible();
  await page.reload();
  await waitForWorld(page);
  await expect(page.getByTestId('atlas-tab-units')).toHaveAttribute('aria-selected', 'true');
});

test('travel speeds convert with units, revert out-of-range input, and persist', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  await page.getByTestId('atlas-tab-units').click();
  await expectNoAnonymousFormControls(page);
  const rail = page.getByTestId('travel-speed-rail');
  await expect(rail).toHaveValue('60');
  await rail.fill('100');
  await rail.press('Enter');
  await page.getByTestId('distance-unit-imperial').click();
  await expect(rail).toHaveValue('62');
  await page.reload();
  await waitForWorld(page);
  await page.getByTestId('atlas-tab-units').click();
  await expect(rail).toHaveValue('62');
  await page.getByTestId('travel-speed-reset').click();
  await expect(rail).toHaveValue('37');

  // Out-of-range input (valid range 1–2000 km/h, integer display) reverts instead of clamping:
  // 0.4 mph rounds to 0 < 1; 99999 mph is far above the ceiling.
  for (const bad of ['0.4', '99999']) {
    await rail.fill(bad);
    await rail.press('Enter');
    await expect(rail).toHaveValue('37');
  }
});

test('manual burg count regenerates with the requested count; transport toggles persist', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await page.goto('/');
  const summary = page.getByTestId('world-summary');
  await waitForWorld(page);
  await page.getByTestId('toggle-style-panel').click();
  await expect(page.getByTestId('overlay-toggle-airships')).toBeVisible();
  await page.getByTestId('atlas-tab-realms').click();
  const burgs = page.getByTestId('settlement-count-input');
  await expect(burgs).toBeVisible();
  await expect(burgs).toHaveValue('1000');
  await expect(page.getByTestId('settlement-count-readout')).toHaveText('Auto');
  await expectNoAnonymousFormControls(page);
  const tsBeforeRegen = await latestCachedWorldTimestamp(page);
  await regenerate(page, async () => {
    await burgs.fill('40');
    await page.getByTestId('transport-tech-airship').uncheck();
  });
  await expect(page.getByTestId('settlement-count-readout')).toHaveText('40');
  await expect(summary).toHaveAttribute('data-settlements', '40');
  await expect(page.getByTestId('overlay-toggle-airships')).toHaveCount(0);
  await expect(page.getByTestId('overlay-toggle-trains')).toBeVisible();
  await expect(page.getByTestId('overlay-toggle-teleportation')).toBeVisible();
  await page.getByTestId('atlas-tab-units').click();
  await expect(page.getByTestId('travel-speed-airship')).toHaveCount(0);
  await expect(page.getByTestId('travel-speed-rail')).toBeVisible();
  // Wait for both the 1500ms world-cache save and the 250ms session save before reloading.
  await expect.poll(() => latestCachedWorldTimestamp(page), { timeout: 10_000 }).toBeGreaterThan(tsBeforeRegen);
  await page.waitForTimeout(400);
  await page.reload();
  await waitForWorld(page);
  await expect(page.getByTestId('travel-speed-airship')).toHaveCount(0);
  await expect(page.getByTestId('travel-speed-rail')).toBeVisible();
  await page.getByTestId('atlas-tab-realms').click();
  await expect(page.getByTestId('transport-tech-airship')).not.toBeChecked();
  await expect(page.getByTestId('settlement-count-input')).toHaveValue('40');
  await expect(page.getByTestId('overlay-toggle-airships')).toHaveCount(0);
  await expect(page.getByTestId('overlay-toggle-trains')).toBeVisible();
});
