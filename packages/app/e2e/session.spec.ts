// What the studio keeps between visits: how it was left (the session) and the world it showed
// (kept, so a reload opens it without building it again). Owner, 2026-11-25.
import type { Page } from '@playwright/test';
import { coldTest, expect, test } from './fixtures.js';
import { buildAndKeep, cameraOf, openStudio, regenerate, textOf, waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

/** Leaves the studio in a state unlike a fresh one, and returns where the map was left looking. */
async function leaveTheStudioChanged(page: Page) {
  // A world setting applied, and another changed but not applied.
  await regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subarctic'));
  await page.getByTestId('climate-band-select').selectOption('temperate-south');
  await expect(page.getByTestId('regenerate-dot')).toBeVisible();
  // An emptied seed box is not a seed.
  await page.getByTestId('seed-input').fill('');

  await page.getByTestId('atlas-tab-units').click();
  await page.getByTestId('distance-unit-imperial').click();
  await page.getByTestId('temp-unit-fahrenheit').click();

  // The map moved from where the world was first shown.
  const canvas = page.getByTestId('map-canvas');
  const before = await cameraOf(canvas);
  await canvas.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('+');
  await expect.poll(async () => (await cameraOf(canvas)).zoom).toBeGreaterThan(before.zoom);
  const camera = await cameraOf(canvas);
  expect(camera.lon).toBeGreaterThan(before.lon);

  // Panels: Atlas shut, Layers and the Map Key open. A layer off on one style, another style chosen.
  await page.getByTestId('toggle-generator-panel').click();
  await page.getByTestId('toggle-style-panel').click();
  await page.getByTestId('overlay-toggle-polities').click();
  await expect(page.getByTestId('overlay-toggle-polities')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('style-option-fantasy-parchment').click();
  await expect(page.getByTestId('overlay-toggle-polities')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('biome-info-button').click();
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();
  return camera;
}

test('a reload brings the studio back as it was left', async ({ page }) => {
  await openStudio(page);
  const camera = await leaveTheStudioChanged(page);

  await page.reload();
  await waitForWorld(page);

  await expect(page.getByTestId('toggle-generator-panel')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('toggle-style-panel')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();
  await expect(page.getByTestId('style-option-fantasy-parchment')).toHaveAttribute('aria-pressed', 'true');
  const after = await cameraOf(page.getByTestId('map-canvas'));
  expect(after.lon).toBeCloseTo(camera.lon, 3);
  expect(after.lat).toBeCloseTo(camera.lat, 3);
  expect(after.zoom).toBeCloseTo(camera.zoom, 2);

  // Each style remembers its own layers.
  await page.getByTestId('style-option-clean-atlas').click();
  await expect(page.getByTestId('overlay-toggle-polities')).toHaveAttribute('aria-pressed', 'false');

  await page.getByTestId('toggle-generator-panel').click();
  await expect(page.getByTestId('atlas-tab-units')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');

  // The world is the one that was built; the setting changed since still waits for Regenerate.
  await page.getByTestId('atlas-tab-geography').click();
  const summary = page.getByTestId('world-summary');
  await expect(summary).toHaveAttribute('data-climate', 'subarctic');
  await expect(page.getByTestId('climate-band-select')).toHaveValue('temperate-south');
  await expect(page.getByTestId('regenerate-dot')).toBeVisible();
  await expect(page.getByTestId('seed-input')).toHaveValue((await summary.getAttribute('data-seed'))!);
});

// A picker left open is a popover, which would sit above the loading overlay: it stays shut until
// the world is shown, and opening it again must not pull focus into it.
test('a landmass picker left open reopens only once the world is shown, without taking focus', async ({ page }) => {
  await openStudio(page);
  await page.getByTestId('template-picker-trigger').click();
  const listbox = page.getByTestId('template-picker-listbox');
  await expect(listbox).toBeVisible();

  // The world cannot be shown until the worker script arrives, so the loading state is held here.
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/world.worker*', async (route) => {
    await held;
    await route.continue();
  });
  await page.reload();
  await expect(page.getByTestId('loading-backdrop')).toBeVisible();
  await expect(listbox).toBeHidden();

  release();
  await waitForWorld(page);
  await expect(listbox).toBeVisible();
  // A focus move would be made on the next frame; two frames on, focus is still outside the list.
  const focusInside = await listbox.evaluate(
    (el) =>
      new Promise<boolean>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.contains(document.activeElement)))),
      ),
  );
  expect(focusInside).toBe(false);
});

/** How many worlds this page has built: the generator marks the start of its first stage each time. */
const worldsBuilt = (page: Page): Promise<number> =>
  page.evaluate(() => performance.getEntriesByType('mark').filter((m) => m.name === 'fm:stage:mesh:start').length);

const summaryOf = (page: Page) =>
  page.getByTestId('world-summary').evaluate((el) => {
    const { seed, template, settlements, polities, rivers, bounds, widthKm, climate, rotation } = (el as HTMLElement).dataset;
    return { seed, template, settlements, polities, rivers, bounds, widthKm, climate, rotation };
  });

async function chooseWorld(page: Page, seed: string, template: string): Promise<void> {
  await page.getByTestId('seed-input').fill(seed);
  await page.getByTestId('seed-input').press('Enter');
  await page.getByTestId('template-picker-trigger').click();
  await page.getByTestId(`template-option-${template}`).click();
}

test('a world once built is opened again without building it: after a reload, and when its settings come back', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await openStudio(page);
  expect(await worldsBuilt(page)).toBe(0);
  const first = await summaryOf(page);

  // A new world is built once, and a reload opens it without building.
  await buildAndKeep(page, () => regenerate(page, () => chooseWorld(page, '4242', 'atoll')));
  expect(await worldsBuilt(page)).toBe(1);
  const atoll = await summaryOf(page);
  expect(atoll.template).toBe('atoll');
  await page.reload();
  await waitForWorld(page);
  expect(await worldsBuilt(page)).toBe(0);
  expect(await summaryOf(page)).toEqual(atoll);

  // Settings that were built before open that world, without building.
  await regenerate(page, () => chooseWorld(page, first.seed!, first.template!));
  expect(await worldsBuilt(page)).toBe(0);
  expect(await summaryOf(page)).toEqual(first);
});

// Issue #44: a name given to a country by hand is part of the world.
test('a world changed by hand is opened again as changed: its climate and a renamed country', async ({ page }) => {
  await openStudio(page);
  await buildAndKeep(page, () =>
    regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subarctic')),
  );
  const edited = await summaryOf(page);
  expect(edited.climate).toBe('subarctic');

  const realm = page.locator('button[data-map-feature-kind="realm"]').first();
  const realmId = (await realm.getAttribute('data-map-feature-id'))!;
  const generated = await textOf(realm);
  await realm.focus();
  const title = page.getByTestId('inspector-title');
  await expect(title).toHaveText(generated);
  await page.getByTestId('inspector-rename').click();
  const input = page.getByTestId('inspector-title-input');
  await expect(input).toBeFocused();
  // Escape gives the name up; Enter keeps it. Letters the map has not drawn yet are drawn.
  await input.fill('Never Kept');
  await input.press('Escape');
  await expect(title).toHaveText(generated);
  await page.getByTestId('inspector-rename').click();
  await input.fill('Ærømark Ŧing');
  await input.press('Enter');
  await expect(title).toHaveText('Ærømark Ŧing');
  // The world is not built again for a name: the inspector stays open on the country.
  await expect(page.getByTestId('feature-inspector')).toBeVisible();
  expect(await worldsBuilt(page)).toBe(0);

  await page.reload();
  await waitForWorld(page);
  expect(await worldsBuilt(page)).toBe(0);
  expect(await summaryOf(page)).toEqual(edited);
  const renamed = page.locator(`button[data-map-feature-id="${realmId}"]`);
  await expect(renamed).toHaveText('Ærømark Ŧing');
  await renamed.focus();
  await expect(page.getByTestId('inspector-rename')).toHaveAttribute('title', `Renamed from ${generated}`);
});

test('a worker that fails to load shows the error, and Retry recovers', async ({ page }) => {
  // The worker script fails on its first request only.
  let failed = false;
  await page.route('**/world.worker*', async (route) => {
    if (failed) return route.continue();
    failed = true;
    await route.abort();
  });
  await page.goto('/');

  const overlay = page.getByTestId('loading-overlay');
  const retry = page.getByTestId('loading-retry');
  await expect(retry).toBeVisible();
  await expect(overlay.getByRole('alert')).toContainText('world worker');
  // Focus moves to Retry, the studio stays inert, and the overlay is the only alert.
  await expect(retry).toBeFocused();
  await expect(page.getByTestId('studio-content')).toHaveAttribute('inert', '');
  await expect(page.getByRole('alert')).toHaveCount(1);

  await retry.click();
  await waitForWorld(page);
});

// Storage that is blocked never has defaults shown or written over it without the visitor being
// told: the studio asks, and starting a new world is the visitor's choice (design spec, 6.1).
coldTest('with storage blocked the studio says so and asks before starting a new world', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  // In Chromium `indexedDB` is an own property of `window`, so it is stubbed there.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      get() {
        throw new DOMException('IndexedDB blocked', 'SecurityError');
      },
      configurable: true,
    });
  });
  await page.goto('/');

  await expect(page.getByRole('alert')).toContainText('IndexedDB blocked');
  await expect(page.getByTestId('world-summary')).toHaveCount(0);
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0);
  await page.getByRole('button', { name: 'New world' }).click();
  await expect(page.getByTestId('loading-overlay')).toHaveAttribute('data-mode', 'generate');
  expect(pageErrors).toEqual([]);
});
