// A town at street level (city tile design, 2026-11-20): its streets and buildings are drawn, the
// names on them can be clicked, and a reload comes back to the same streets.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { cameraOf, capitalOnScreen, coloursDrawn, openStudio, tilesSettled, waitForWorld, watchForErrors } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

/**
 * Moves the pointer over the map in a grid until it is on the name of a quarter or landmark, and
 * returns that point. The map says which name the pointer is on.
 */
async function pointOnAStreetName(page: Page): Promise<{ x: number; y: number }> {
  const canvas = page.getByTestId('map-canvas');
  for (let y = 140; y <= 760; y += 20) {
    for (let x = 120; x <= 1320; x += 30) {
      await page.mouse.move(x, y);
      if (/^(ward|landmark)-/.test((await canvas.getAttribute('data-hovered-label')) ?? '')) return { x, y };
    }
  }
  throw new Error('No quarter or landmark name is drawn anywhere on the street-level map');
}

test('a town is entered at street level: its streets are drawn, their names can be clicked, and a reload returns there', async ({
  page,
}) => {
  const errors = watchForErrors(page);
  await openStudio(page);
  const canvas = page.getByTestId('map-canvas');
  await page.getByTestId('toggle-generator-panel').click();
  await expect(page.getByTestId('toggle-generator-panel')).toHaveAttribute('aria-expanded', 'false');

  // Into the capital: a click on it, then Enter on the map.
  await canvas.click({ position: await capitalOnScreen(canvas) });
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await cameraOf(canvas)).zoom).toBeGreaterThanOrEqual(15);
  // One zoom step closer with the wheel, to where quarter and landmark names are drawn.
  await page.getByTestId('inspector-close').click();
  await page.mouse.move(720, 450);
  await page.mouse.wheel(0, -700);
  await expect.poll(async () => (await cameraOf(canvas)).zoom).toBeGreaterThanOrEqual(16);
  await tilesSettled(page);
  expect(await coloursDrawn(page)).toBeGreaterThan(4);

  // A name on the streets is a thing to click: the inspector opens on it, under its town.
  const name = await pointOnAStreetName(page);
  await page.mouse.click(name.x, name.y);
  await expect(page.getByTestId('inspector-street-focus')).toBeVisible();
  await expect(page.getByTestId('inspector-breadcrumbs')).toBeVisible();
  await expect(page.getByTestId('inspector-settlement')).toHaveCount(0);

  const left = await cameraOf(canvas);
  await page.reload();
  await waitForWorld(page);
  await tilesSettled(page);
  const back = await cameraOf(canvas);
  expect(back.zoom).toBeCloseTo(left.zoom, 2);
  expect(back.lon).toBeCloseTo(left.lon, 3);
  expect(back.lat).toBeCloseTo(left.lat, 3);
  expect(await coloursDrawn(page)).toBeGreaterThan(4);
  errors.expectNone();
});
