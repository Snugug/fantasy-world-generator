import { expect, test } from '@playwright/test';

test('cartography studio: default atlas style, zero console errors, mouse-invariant scale bar, seed/template workflow, overlays, live GLSL studio, and capital inspector', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  await page.goto('/');

  // 1. Wait for initial world generation summary badge & verify default clean-atlas style
  const summary = page.getByTestId('world-summary');
  await expect(summary).toContainText('settlements', { timeout: 30_000 });
  await expect(page.getByTestId('style-select')).toHaveValue('clean-atlas');

  // Verify every form control has explicit id and name attributes (zero anonymous form fields)
  const missingFormAttrs = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, select, textarea'));
    return controls
      .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
      .map((el) => el.outerHTML);
  });
  expect(missingFormAttrs).toEqual([]);

  // Verify toggle-shader-editor is 100% visible in viewport on 900px desktop without scrolling
  const shaderBtnBox = await page.getByTestId('toggle-shader-editor').boundingBox();
  expect(shaderBtnBox).not.toBeNull();
  expect(shaderBtnBox!.y + shaderBtnBox!.height).toBeLessThan(900);

  // Verify WebGL2 canvas actually rendered non-uniform cartographic pixels
  await expect
    .poll(
      async () => {
        return await page.evaluate(() => {
          const canvas = document.querySelector('[data-testid="map-canvas"]') as HTMLCanvasElement | null;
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

  // 2. ScaleHud mouse-move invariance across latitude sweep, then wheel zoom update
  const scaleLabel = page.getByTestId('scale-bar-label');
  const scaleRule = page.getByTestId('scale-bar-rule');
  const initialScaleText = (await scaleLabel.textContent())?.trim();
  expect(initialScaleText).toMatch(/^\d+ (m|km)$/);
  const initialRuleWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
  expect(initialRuleWidth).toBeGreaterThanOrEqual(60);
  expect(initialRuleWidth).toBeLessThanOrEqual(160);

  await page.mouse.move(300, 120);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(500, 450);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  await page.mouse.move(700, 780);
  expect((await scaleLabel.textContent())?.trim()).toBe(initialScaleText);
  expect(await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth)).toBe(initialRuleWidth);

  // Dispatch wheel zoom on map-canvas and assert scale bar or zoom readout updates
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -650);
  await expect
    .poll(async () => {
      const nextText = (await scaleLabel.textContent())?.trim();
      const nextWidth = await scaleRule.evaluate((el) => (el as HTMLElement).offsetWidth);
      return nextText !== initialScaleText || nextWidth !== initialRuleWidth;
    })
    .toBe(true);

  // 3. New Map & Seed / Template controls
  const seed2026SummaryText = (await summary.textContent())?.trim();
  const seedInput = page.getByTestId('seed-input');
  await expect(seedInput).toHaveValue('2026');

  await page.getByTestId('new-map-button').click();
  await expect(seedInput).not.toHaveValue('2026');
  const rolledSeed = await seedInput.inputValue();
  await expect(summary).toHaveAttribute('data-seed', rolledSeed, { timeout: 25_000 });

  // Load Seed '2026' and verify deterministic summary matches
  await seedInput.fill('2026');
  await page.getByTestId('load-seed-button').click();
  await expect(summary).toHaveAttribute('data-seed', '2026', { timeout: 25_000 });
  expect((await summary.textContent())?.trim()).toBe(seed2026SummaryText);

  // Switch template-select to 'inland-sea' and verify auto-regeneration completes
  await page.getByTestId('template-select').selectOption('inland-sea');
  await expect(summary).toHaveAttribute('data-template', 'inland-sea', { timeout: 25_000 });

  // 4. Styles & Overlays
  const styleSelect = page.getByTestId('style-select');
  for (const styleId of ['clean-atlas', 'fantasy-parchment', 'fmg-heightmap', 'fmg-biomes']) {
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

  // Ensure structural layers are never exposed as checkboxes
  await expect(page.locator('[data-testid="layer-toggle-landmass"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-ocean"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-lakes"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="layer-toggle-coastlines"]')).toHaveCount(0);

  // 5. Live GLSL Shader Studio
  await page.getByTestId('toggle-shader-editor').click();
  const glslInput = page.getByTestId('custom-glsl-input');
  await expect(glslInput).toBeVisible();

  const initialGlsl = await glslInput.inputValue();
  expect(initialGlsl).toContain('#version 300 es');
  expect(initialGlsl.length).toBeGreaterThan(120);

  // Verify shader-target-select still has no anonymous form controls inside modal/panel
  const panelMissingAttrs = await page.evaluate(() => {
    const controls = Array.from(document.querySelectorAll('input, select, textarea'));
    return controls
      .filter((el) => !el.getAttribute('id') || !el.getAttribute('name'))
      .map((el) => el.outerHTML);
  });
  expect(panelMissingAttrs).toEqual([]);

  // Click Elevation Contours preset and verify zero shader diagnostics
  await page.getByTestId('shader-preset-contours').click();
  await expect(page.locator('[data-testid="shader-diagnostics"]')).toHaveCount(0);

  // Click Animated Sea Shimmer & Engraved Copperplate presets as well to ensure all presets compile cleanly
  await page.getByTestId('shader-preset-shimmer').click();
  await expect(page.locator('[data-testid="shader-diagnostics"]')).toHaveCount(0);
  await page.getByTestId('shader-preset-sepia').click();
  await expect(page.locator('[data-testid="shader-diagnostics"]')).toHaveCount(0);

  // Fill broken GLSL, apply, verify diagnostics banner shows INVALID_IDENTIFIER, then reset and verify it disappears
  await glslInput.fill(
    '#version 300 es\nprecision highp float;\nvoid main() { INVALID_IDENTIFIER; }',
  );
  await page.getByTestId('apply-custom-glsl').click();
  await expect(page.getByTestId('shader-diagnostics')).toContainText('INVALID_IDENTIFIER');

  await page.getByTestId('reset-custom-glsl').click();
  await expect(page.locator('[data-testid="shader-diagnostics"]')).toHaveCount(0);

  // Close shader studio so right side is clear
  await page.getByTestId('toggle-shader-editor').click();

  // 6. Feature Inspector
  await page.getByTestId('inspect-first-capital').click();
  const inspector = page.getByTestId('feature-inspector');
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('Administrative Tier');
  await expect(inspector).toContainText('Institutions');
  await expect(inspector).toContainText('Wards');

  // Verify zero console errors and zero uncaught page errors throughout session
  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
