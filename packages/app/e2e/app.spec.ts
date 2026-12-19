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

function attachStudioErrorCollectors(page: Page): { pageErrors: string[]; consoleErrors: string[] } {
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
  return { pageErrors, consoleErrors };
}

async function readWorldCounts(page: Page): Promise<string> {
  const summary = page.getByTestId('world-summary');
  return (
    await Promise.all(
      ['data-polities', 'data-settlements', 'data-rivers'].map((a) => summary.getAttribute(a)),
    )
  ).join(',');
}

async function verifyInitialLoadAndPanels(page: Page): Promise<void> {
  const summary = page.getByTestId('world-summary');
  await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-cells', '32000');
  await expect(summary).toHaveAttribute('data-template', 'continents');
  await expect(summary).toHaveAttribute('data-aspect', '16:9');
  await expect(page.locator('[data-testid="generate-button"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="cells-slider"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="orientation-landscape"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="orientation-portrait"]')).toHaveCount(0);
  await expect(page.getByTestId('rotate-map-button')).toBeVisible();

  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  const collapsedLayersBox = await toggleStyleBtn.boundingBox();
  expect(collapsedLayersBox).not.toBeNull();
  expect(collapsedLayersBox!.x).toBeGreaterThan(1350);
  expect(collapsedLayersBox!.y).toBeGreaterThan(830);
  expect(collapsedLayersBox!.width).toBeLessThanOrEqual(46);
  expect(collapsedLayersBox!.height).toBeLessThanOrEqual(46);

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

  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('style-option-clean-atlas')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('style-option-clean-atlas')).toContainText('Political');
  await expect(page.locator('#style-panel-body').getByTestId('distance-unit-metric')).toHaveCount(0);
  await expectNoAnonymousFormControls(page);
}

async function verifyCanvasPixels(page: Page): Promise<void> {
  const mapCanvas = page.getByTestId('map-canvas');
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: 90_000 });
  const touchAction = await mapCanvas.evaluate((el) => getComputedStyle(el).touchAction);
  expect(touchAction).toBe('none');

  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="map-canvas"]') as HTMLCanvasElement | null;
          if (!canvas) return 0;
          window.dispatchEvent(new Event('resize'));
          const gl = canvas.getContext('webgl2');
          if (!gl) return 0;
          const { width: w, height: h } = canvas;
          const buf = new Uint8Array(w * h * 4);
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          const uniqueColors = new Set<string>();
          for (let gx = 1; gx <= 7; gx++) {
            for (let gy = 1; gy <= 7; gy++) {
              const off = (Math.floor((h * gy) / 8) * w + Math.floor((w * gx) / 8)) * 4;
              uniqueColors.add(`${buf[off]},${buf[off + 1]},${buf[off + 2]}`);
            }
          }
          return uniqueColors.size;
        }),
      { timeout: 90_000 },
    )
    .toBeGreaterThan(2);
}

async function verifyStylesAndOverlays(page: Page): Promise<void> {
  for (const styleId of ['clean-atlas', 'fantasy-parchment', 'hypsometric-relief', 'biomes-climate']) {
    const btn = page.getByTestId(`style-option-${styleId}`);
    expect((await btn.textContent()) ?? '').not.toContain('FMG');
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

  for (const structural of ['rivers', 'landmass', 'ocean', 'map-ocean', 'lakes', 'coastlines', 'map-frame']) {
    await expect(page.locator(`[data-testid="overlay-toggle-${structural}"]`)).toHaveCount(0);
  }
}

async function verifyLandInspectorAndUnits(page: Page): Promise<void> {
  const inspector = page.getByTestId('feature-inspector');
  const scaleHud = page.getByTestId('scale-hud');
  await expect(scaleHud).toBeVisible();
  await expect(inspector).toBeHidden();

  await page.getByTestId('overlay-toggle-trains').click();
  await page.getByTestId('overlay-toggle-airships').click();
  await page.getByTestId('overlay-toggle-teleportation').click();
  await page.getByTestId('map-canvas').click({ position: { x: 900, y: 460 } });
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

  const inspectorBox = (await inspector.boundingBox())!;
  const scaleBox = (await scaleHud.boundingBox())!;
  expect(
    inspectorBox.x + inspectorBox.width <= scaleBox.x ||
      inspectorBox.x >= scaleBox.x + scaleBox.width ||
      inspectorBox.y + inspectorBox.height <= scaleBox.y ||
      inspectorBox.y >= scaleBox.y + scaleBox.height,
  ).toBe(true);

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
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('map-width-readout')).toHaveText('3,977 mi');

  await page.getByTestId('atlas-tab-units').click();
  await page.getByTestId('distance-unit-metric').click();
  await page.getByTestId('temp-unit-celsius').click();
  await expect(page.getByTestId('scale-bar-label')).toHaveText(/^\d+ (m|km)$/);
  await page.getByTestId('atlas-tab-geography').click();

  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('inspector-close').click();
  await expect(inspector).toBeHidden();
}

async function verifyCapitalInspectAndCameraPersistence(page: Page): Promise<void> {
  const mapCanvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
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

  const closeBtn = page.getByTestId('inspector-close');
  const closeBefore = (await closeBtn.boundingBox())!;
  await inspector.locator('.inspector-body').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  expect((await closeBtn.boundingBox())!.y).toBeCloseTo(closeBefore.y, 0);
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

  await page.mouse.move(760, 450);
  await page.mouse.down();
  await page.mouse.move(680, 410, { steps: 5 });
  await page.mouse.up();
  const bookmarkedLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const bookmarkedLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  const bookmarkedZoom = Number(await mapCanvas.getAttribute('data-zoom'));
  expect(bookmarkedZoom).toBeCloseTo(Number(zoomBeforeClick), 2);

  await page.waitForTimeout(400);
  await page.reload();
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, { timeout: 90_000 });
  expect(Number(await mapCanvas.getAttribute('data-center-lon'))).toBeCloseTo(bookmarkedLon, 3);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeCloseTo(bookmarkedLat, 3);
  expect(Number(await mapCanvas.getAttribute('data-zoom'))).toBeCloseTo(bookmarkedZoom, 1);
}

async function verifyClimateAndRotationPersistence(page: Page): Promise<void> {
  const summary = page.getByTestId('world-summary');
  const mapCanvas = page.getByTestId('map-canvas');
  await page.getByTestId('atlas-tab-geography').click();
  const initialCounts = await readWorldCounts(page);
  expect(initialCounts).toMatch(/^\d+,\d+,\d+$/);
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await page.waitForTimeout(300);
  await expect(summary).not.toHaveAttribute('data-climate', 'subarctic');
  await expect(page.getByTestId('regenerate-dot')).toBeVisible();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-climate', 'subarctic', { timeout: 25_000 });
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);
  expect(await readWorldCounts(page)).toBe(initialCounts);

  await page.getByTestId('climate-band-select').selectOption('temperate-south');
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-climate', 'temperate-south', { timeout: 25_000 });
  expect(await readWorldCounts(page)).toBe(initialCounts);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeLessThan(-20);

  const tsBeforeTemp = await latestCachedWorldTimestamp(page);
  await regenerate(page, () => page.getByTestId('temp-offset-select').selectOption('-5').then(() => {}));
  expect(await readWorldCounts(page)).toBe(initialCounts);
  await expect.poll(() => latestCachedWorldTimestamp(page), { timeout: 10_000 }).toBeGreaterThan(tsBeforeTemp);
  await page.reload();
  await waitForWorld(page);
  await expect(page.getByTestId('temp-offset-select')).toHaveValue('-5');
  await expect(summary).toHaveAttribute('data-climate', 'temperate-south');
  expect(await readWorldCounts(page)).toBe(initialCounts);

  const tsBeforeRotate = await latestCachedWorldTimestamp(page);
  await page.getByTestId('rotate-map-button').click();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-aspect', '9:16', { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-rotation', '1');
  await waitForWorld(page);
  const rotatedCounts = await readWorldCounts(page);
  expect(rotatedCounts).toMatch(/^\d+,\d+,\d+$/);
  await expect.poll(async () => Number(await mapCanvas.getAttribute('data-center-lat'))).not.toBeNaN();
  const rotatedLon = Number(await mapCanvas.getAttribute('data-center-lon'));
  const rotatedLat = Number(await mapCanvas.getAttribute('data-center-lat'));
  await expect.poll(() => latestCachedWorldTimestamp(page), { timeout: 10_000 }).toBeGreaterThan(tsBeforeRotate);
  await page.reload();
  await waitForWorld(page);
  await expect(summary).toHaveAttribute('data-rotation', '1');
  expect(await readWorldCounts(page)).toBe(rotatedCounts);
  expect(Number(await mapCanvas.getAttribute('data-center-lon'))).toBeCloseTo(rotatedLon, 3);
  expect(Number(await mapCanvas.getAttribute('data-center-lat'))).toBeCloseTo(rotatedLat, 3);
}

const ALL_TEMPLATES = [
  'continents', 'old-world', 'pangea', 'archipelago', 'shattered', 'fractious', 'mediterranean',
  'peninsula', 'isthmus', 'high-island', 'low-island', 'volcano', 'atoll', 'taklamakan',
];

async function verifyTemplatePickerAndAtollRegen(page: Page): Promise<void> {
  const summary = page.getByTestId('world-summary');
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('seed-lock-button')).toHaveCount(0);
  const seedInput = page.getByTestId('seed-input');
  await expect(seedInput).toHaveValue('2026');
  await page.getByTestId('randomize-seed').click();
  await expect(seedInput).not.toHaveValue('2026');
  const rolledSeed = await seedInput.inputValue();
  await expect(page.getByTestId('regenerate')).toHaveAttribute('data-needed', 'true');

  await page.getByTestId('format-card-a4').click();
  const dockBoxBeforePicker = await page.getByTestId('left-dock').boundingBox();
  const fmtBoxBeforePicker = await page.getByTestId('format-card-a4').boundingBox();
  expect(dockBoxBeforePicker).not.toBeNull();
  expect(fmtBoxBeforePicker).not.toBeNull();

  await page.getByTestId('template-picker-trigger').click();
  await expect(page.getByTestId('template-picker-listbox')).toBeVisible();
  const dockBoxDuringPicker = await page.getByTestId('left-dock').boundingBox();
  const fmtBoxDuringPicker = await page.getByTestId('format-card-a4').boundingBox();
  expect(Math.abs(dockBoxDuringPicker!.height - dockBoxBeforePicker!.height)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(fmtBoxDuringPicker!.y - fmtBoxBeforePicker!.y)).toBeLessThanOrEqual(0.5);
  for (const tpl of ALL_TEMPLATES) {
    await expect(page.getByTestId(`template-option-${tpl}`)).toBeVisible();
    const previewImg = page.getByTestId(`template-preview-${tpl}`);
    await expect(previewImg).toBeVisible();
    await expect.poll(() => previewImg.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const dims = await previewImg.evaluate((el) => ({
      w: (el as HTMLImageElement).naturalWidth,
      h: (el as HTMLImageElement).naturalHeight,
    }));
    expect(dims).toEqual({ w: 96, h: 54 });
  }
  await page.getByTestId('template-option-atoll').click();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-seed', rolledSeed, { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-aspect', 'a4-portrait', { timeout: 90_000 });
  await expect(summary).toHaveAttribute('data-template', 'atoll', { timeout: 90_000 });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: 90_000 });
}

const ALL_BIOME_GUIDE_IDS = [
  'ocean', 'lake', 'ice', 'tundra', 'boreal-forest', 'temperate-rainforest',
  'temperate-deciduous-forest', 'temperate-grassland', 'mediterranean-scrub',
  'desert', 'savanna', 'tropical-seasonal-forest', 'tropical-rainforest', 'wetland', 'alpine',
];

async function verifyPostZoomAndBiomeGuide(page: Page): Promise<void> {
  const mapCanvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  await page.mouse.move(760, 460);
  await page.mouse.wheel(0, -450);
  await page.mouse.down();
  await page.mouse.move(680, 420, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Number(await mapCanvas.getAttribute('data-capital-screen-x'))).not.toBeNaN();
  const postZoomCapX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  const postZoomCapY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (postZoomCapX > 360 && postZoomCapX < 1400 && postZoomCapY > 50 && postZoomCapY < 850) {
    await mapCanvas.click({ position: { x: postZoomCapX, y: postZoomCapY } });
    await expect(inspector.getByTestId('inspector-biome')).not.toHaveText('Ocean');
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
  }

  const biomeInfoBtn = page.getByTestId('biome-info-button');
  await expect(biomeInfoBtn).toBeVisible();
  const infoBtnBox = (await biomeInfoBtn.boundingBox())!;
  expect(infoBtnBox.width).toBeCloseTo(38, 1);
  expect(infoBtnBox.height).toBeCloseTo(38, 1);
  expect(infoBtnBox.x + infoBtnBox.width).toBeGreaterThanOrEqual(1410);
  expect(infoBtnBox.y).toBeLessThanOrEqual(24);

  const hudBeforeInfo = await page.getByTestId('bottom-left-hud').boundingBox();
  await biomeInfoBtn.click();
  const biomePopover = page.getByTestId('biome-info-popover');
  await expect(biomePopover).toBeVisible();
  const hudDuringInfo = await page.getByTestId('bottom-left-hud').boundingBox();
  expect(Math.abs(hudDuringInfo!.y - hudBeforeInfo!.y)).toBeLessThanOrEqual(0.5);
  for (const biomeId of ALL_BIOME_GUIDE_IDS) {
    await expect(page.getByTestId(`biome-guide-item-${biomeId}`)).toBeVisible();
  }
  await biomeInfoBtn.click();
  await expect(biomePopover).toBeHidden();
}

test('cartography studio: 32k cells, hypsometric template previews, compact FMG atlas & bottom-right layers, non-destructive scale/climate/rotate, zero hover layout shift, and IndexedDB session persistence', async ({
  page,
}) => {
  test.setTimeout(600_000);
  const { pageErrors, consoleErrors } = attachStudioErrorCollectors(page);
  await page.goto('/');

  await verifyInitialLoadAndPanels(page);
  await verifyCanvasPixels(page);
  await verifyStylesAndOverlays(page);
  await verifyLandInspectorAndUnits(page);
  await verifyCapitalInspectAndCameraPersistence(page);
  await verifyClimateAndRotationPersistence(page);
  await verifyTemplatePickerAndAtollRegen(page);
  await verifyPostZoomAndBiomeGuide(page);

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
