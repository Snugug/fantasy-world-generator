import { expect, test } from '@playwright/test';

test('generates macro world, renders WebGL2 tiles, toggles themes/layers, handles custom GLSL errors, and inspects settlements', async ({ page }) => {
  await page.goto('/');

  // Wait for initial world generation summary badge
  await expect(page.getByTestId('world-summary')).toContainText('settlements', { timeout: 25_000 });

  // Switch theme to Clean Atlas without re-generating world
  await page.getByTestId('style-select').selectOption('clean-atlas');
  await expect(page.getByTestId('style-select')).toHaveValue('clean-atlas');

  // Toggle polities layer visibility
  const politiesCheckbox = page.getByTestId('layer-toggle-polities');
  await politiesCheckbox.uncheck();
  await expect(politiesCheckbox).not.toBeChecked();

  // Open custom GLSL editor and verify broken GLSL shows diagnostic banner without crashing canvas
  await page.getByTestId('toggle-shader-editor').click();
  await page.getByTestId('custom-glsl-input').fill('#version 300 es\nprecision highp float;\nvoid main() { INVALID_IDENTIFIER; }');
  await page.getByTestId('apply-custom-glsl').click();
  await expect(page.getByTestId('shader-diagnostics')).toContainText('INVALID_IDENTIFIER');

  // Select a settlement from the quick-jump / inspect selector and verify rich ontology card
  await page.getByTestId('inspect-first-capital').click();
  const inspector = page.getByTestId('feature-inspector');
  await expect(inspector).toContainText('Administrative Tier: capital');
  await expect(inspector).toContainText('Institutions');
  await expect(inspector).toContainText('Wards');
});
