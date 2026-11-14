import { expect, test } from '@playwright/test';

test('cartography studio: default Political Atlas, 25k cells, 14 FMG templates, aspect dimensions, overlays, real canvas settlement click inspector, and zero console errors', async ({
  page,
}) => {
  test.setTimeout(120_000);

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('/');

  // 1. Initial load with 25,000 cells, default style 'clean-atlas' ('Political Atlas'), template 'continents', aspect '16:9'
  const summary = page.getByTestId('world-summary');
  await expect(summary).toContainText('settlements', { timeout: 40_000 });

  const styleSelect = page.getByTestId('style-select');
  await expect(styleSelect).toHaveValue('clean-atlas');
  await expect(styleSelect.locator('option[value="clean-atlas"]')).toHaveText('Political Atlas');

  const templateSelect = page.getByTestId('template-select');
  await expect(templateSelect).toHaveValue('continents');
  await expect(summary).toHaveAttribute('data-template', 'continents');

  const aspectSelect = page.getByTestId('aspect-select');
  await expect(aspectSelect).toHaveValue('16:9');
  await expect(summary).toHaveAttribute('data-aspect', '16:9');

  const cellsSlider = page.getByTestId('cells-slider');
  await expect(cellsSlider).toHaveValue('25000');

  // 2. Zero anonymous form controls (every input, select, textarea has explicit id and name)
  const missingFormAttrs = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, select, textarea'));
    return controls
      .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
      .map((el) => el.outerHTML);
  });
  expect(missingFormAttrs).toEqual([]);

  // 3. Absence assertions: GLSL Shader Studio & Jump-to-Capital buttons are completely removed
  await expect(page.locator('[data-testid="toggle-shader-editor"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="custom-glsl-input"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="inspect-first-capital"]')).toHaveCount(0);

  // Verify WebGL2 canvas actually rendered non-uniform cartographic pixels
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

  // 4. Style names & zero-rebuild style switching
  const styleOptionLabels = await styleSelect.locator('option').allTextContents();
  expect(styleOptionLabels.length).toBeGreaterThanOrEqual(4);
  for (const label of styleOptionLabels) {
    expect(label).not.toContain('FMG');
  }

  for (const styleId of [
    'clean-atlas',
    'fantasy-parchment',
    'hypsometric-relief',
    'biomes-climate',
  ]) {
    await styleSelect.selectOption(styleId);
    await expect(styleSelect).toHaveValue(styleId);
  }
  await styleSelect.selectOption('clean-atlas');

  const politiesCheckbox = page.getByTestId('layer-toggle-polities');
  await expect(politiesCheckbox).toBeChecked();
  await politiesCheckbox.uncheck();
  await expect(politiesCheckbox).not.toBeChecked();
  await politiesCheckbox.check();
  await expect(politiesCheckbox).toBeChecked();

  // Structural layers are never exposed as checkboxes
  await expect(page.locator('[data-testid="layer-toggle-landmass"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-ocean"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-map-ocean"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-lakes"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-coastlines"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-map-frame"]')).toHaveCount(0);

  // 5. Real canvas click opens FeatureInspector on an actual capital settlement
  const mapCanvas = page.getByTestId('map-canvas');
  await expect(mapCanvas).toHaveAttribute('data-capital-screen-x', /.+/);
  let capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
  let capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  if (capX < 336) {
    await page.mouse.move(720, 450);
    await page.mouse.down();
    await page.mouse.move(1120, 450, { steps: 5 });
    await page.mouse.up();
    capX = Number(await mapCanvas.getAttribute('data-capital-screen-x'));
    capY = Number(await mapCanvas.getAttribute('data-capital-screen-y'));
  }

  await mapCanvas.click({ position: { x: capX, y: capY } });
  const inspector = page.getByTestId('feature-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('Administrative Tier');
  await expect(inspector).toContainText('Institutions');
  await expect(inspector).toContainText('Wards');
  await inspector.getByRole('button', { name: 'Close Feature Inspector' }).click();
  await expect(inspector).toHaveCount(0);

  // 6. ScaleHud mouse-move invariance across latitude sweep, then wheel zoom update
  const scaleLabel = page.getByTestId('scale-bar-label');
  const scaleRule = page.getByTestId('scale-bar-rule');
  const initialScaleText = (await scaleLabel.textContent())?.trim();
  expect(initialScaleText).toMatch(/^\d+ (m|km)$/);
  const initialRuleWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
  expect(initialRuleWidth).toBeGreaterThanOrEqual(60);
  expect(initialRuleWidth).toBeLessThanOrEqual(160);

  await page.mouse.move(420, 120);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(650, 450);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(900, 780);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  expect(await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(initialRuleWidth);

  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -650);
  await expect
    .poll(async () => {
      const nextText = (await scaleLabel.textContent())?.trim();
      const nextWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
      return nextText !== initialScaleText || nextWidth !== initialRuleWidth;
    })
    .toBe(true);

  // 7. New Map & Load Seed determinism
  const seed2026SummaryText = (await summary.textContent())?.trim();
  const seedInput = page.getByTestId('seed-input');
  await expect(seedInput).toHaveValue('2026');

  await page.getByTestId('new-map-button').click();
  await expect(seedInput).not.toHaveValue('2026');
  const rolledSeed = await seedInput.inputValue();
  await expect(summary).toHaveAttribute('data-seed', rolledSeed, { timeout: 40_000 });

  await seedInput.fill('2026');
  await page.getByTestId('load-seed-button').click();
  await expect(summary).toHaveAttribute('data-seed', '2026', { timeout: 40_000 });
  expect((await summary.textContent())?.trim()).toBe(seed2026SummaryText);

  // 8. Map Dimensions (16:9, A4, 4:3, Letter) options & switching
  const aspectValues = await aspectSelect
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  expect(aspectValues).toEqual([
    '16:9',
    'a4-landscape',
    '4:3',
    'letter-landscape',
    'letter-portrait',
    'a4-portrait',
  ]);

  const bounds16x9 = await summary.getAttribute('data-bounds');
  expect(bounds16x9).toBeTruthy();

  await aspectSelect.selectOption('a4-landscape');
  await expect(summary).toHaveAttribute('data-aspect', 'a4-landscape', { timeout: 40_000 });
  const boundsA4 = await summary.getAttribute('data-bounds');
  expect(boundsA4).toBeTruthy();
  expect(boundsA4).not.toBe(bounds16x9);

  await aspectSelect.selectOption('4:3');
  await expect(summary).toHaveAttribute('data-aspect', '4:3', { timeout: 40_000 });
  const bounds4x3 = await summary.getAttribute('data-bounds');
  expect(bounds4x3).toBeTruthy();
  expect(bounds4x3).not.toBe(boundsA4);
  expect(bounds4x3).not.toBe(bounds16x9);

  // 9. All 14 canonical landmass templates & switching to 'mediterranean'
  const templateValues = await templateSelect
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  expect(templateValues).toEqual([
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
  ]);

  await templateSelect.selectOption('mediterranean');
  await expect(summary).toHaveAttribute('data-template', 'mediterranean', { timeout: 40_000 });

  // 10. Zero uncaught page errors and zero console errors throughout session
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
