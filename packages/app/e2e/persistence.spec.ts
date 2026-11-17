import { expect, test, type Page } from '@playwright/test';

const READY_TIMEOUT = 60_000;

/** Wait until the world is generated and the loading overlay is gone. */
async function waitForWorld(page: Page): Promise<void> {
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout: READY_TIMEOUT,
  });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
}

/**
 * Whether the popover is open, checked atomically with the loading backdrop; null if the
 * backdrop had already gone (nothing to check).
 */
async function popoverOpenWhileLoading(page: Page, testId: string): Promise<boolean | null> {
  return page.evaluate((id) => {
    if (!document.querySelector('[data-testid="loading-backdrop"]')) return null;
    return document.querySelector(`[data-testid="${id}"]`)?.matches(':popover-open') ?? false;
  }, testId);
}

test('restores panels, popover, units, style, overlays and world settings after reload', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await waitForWorld(page);

  const atlasToggle = page.getByTestId('toggle-generator-panel');
  const layersToggle = page.getByTestId('toggle-style-panel');

  // Climate lives in the atlas panel; change it first while the panel is open.
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic', {
    timeout: READY_TIMEOUT,
  });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });

  // Units live in the atlas Units tab; the active tab persists too.
  await page.getByTestId('atlas-tab-units').click();
  await page.getByTestId('distance-unit-imperial').click();
  await page.getByTestId('temp-unit-fahrenheit').click();
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');

  await atlasToggle.click();
  await expect(atlasToggle).toHaveAttribute('aria-expanded', 'false');
  await layersToggle.click();
  await expect(layersToggle).toHaveAttribute('aria-expanded', 'true');

  await page.getByTestId('style-option-fantasy-parchment').click();
  await expect(page.getByTestId('style-option-fantasy-parchment')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  const polities = page.getByTestId('overlay-toggle-polities');
  await expect(polities).toBeChecked();
  await polities.uncheck();
  await expect(polities).not.toBeChecked();

  await page.getByTestId('biome-info-button').click();
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();

  // Let the 250ms debounced save land.
  await page.waitForTimeout(500);
  await page.reload();
  // A saved-open popover waits for the loading overlay: it would sit above the backdrop.
  await expect(page.getByTestId('loading-backdrop')).toBeVisible();
  expect(await popoverOpenWhileLoading(page, 'biome-info-popover')).not.toBe(true);
  await waitForWorld(page);

  await expect(page.getByTestId('toggle-generator-panel')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(page.getByTestId('toggle-style-panel')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('style-option-fantasy-parchment')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByTestId('overlay-toggle-polities')).not.toBeChecked();
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic');

  await page.getByTestId('close-biome-info').click();
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
  await page.getByTestId('toggle-generator-panel').click();
  await expect(page.getByTestId('atlas-tab-units')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
});

test('change setting then reload immediately restores it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await page.reload();

  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout: READY_TIMEOUT,
  });
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic');
});

test('reload restores the edited world, not a fresh generate from the final settings', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await waitForWorld(page);

  const summary = page.getByTestId('world-summary');
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await expect(summary).toHaveAttribute('data-climate', 'subarctic', { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
  const counts = async () =>
    (
      await Promise.all(
        ['data-polities', 'data-settlements', 'data-rivers'].map((a) => summary.getAttribute(a)),
      )
    ).join(',');
  const before = await counts();
  expect(before).toMatch(/^\d+,\d+,\d+$/);
  const boundsBefore = await summary.getAttribute('data-bounds');

  // Let the 250ms debounced save land.
  await page.waitForTimeout(500);
  await page.reload();
  await waitForWorld(page);

  await expect(summary).toHaveAttribute('data-climate', 'subarctic');
  expect(await counts()).toBe(before);
  await expect(summary).toHaveAttribute('data-bounds', boundsBefore!);
});

test('per-style overlay toggles survive style switching', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  await page.getByTestId('toggle-style-panel').click();
  const polities = page.getByTestId('overlay-toggle-polities');
  await expect(polities).toBeChecked();

  await polities.uncheck();
  await expect(polities).not.toBeChecked();

  await page.getByTestId('style-option-fantasy-parchment').click();
  await expect(page.getByTestId('style-option-fantasy-parchment')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByTestId('style-option-clean-atlas').click();
  await expect(page.getByTestId('style-option-clean-atlas')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(polities).not.toBeChecked();
});

test('loading overlay shows stages and progress then hides', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');

  const overlay = page.getByTestId('loading-overlay');
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveAttribute('data-mode', 'generate');
  await expect(page.getByTestId('loading-backdrop')).toBeVisible();
  await expect(overlay.getByRole('list', { name: 'Loading stages' }).locator('li').first()).toBeVisible();
  await expect(overlay.locator('.current-stage')).toHaveText(/\S+/);
  await expect(overlay.locator('progress')).toHaveCount(1);
  // The full overlay is modal.
  await expect(page.getByTestId('studio-content')).toHaveAttribute('inert', '');

  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout: READY_TIMEOUT,
  });
  await expect(overlay).toHaveCount(0, { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('loading-backdrop')).toHaveCount(0);
  await expect(page.getByTestId('studio-content')).not.toHaveAttribute('inert');
});

test('compact overlay on climate change', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  await page.getByTestId('climate-band-select').selectOption('subarctic');

  const overlay = page.getByTestId('loading-overlay');
  await expect(overlay).toBeVisible({ timeout: 15_000 });
  await expect(overlay).toHaveAttribute('data-mode', 'recomputeClimate');
  await expect(page.getByTestId('loading-backdrop')).toHaveCount(0);
  // The compact overlay leaves the studio usable.
  await expect(page.getByTestId('studio-content')).not.toHaveAttribute('inert');

  await expect(overlay).toHaveCount(0, { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic');
});

test('a worker that fails to load shows the error state, and Retry recovers', async ({ page }) => {
  test.setTimeout(180_000);
  // Abort the worker script on its first load only.
  let aborted = false;
  await page.route('**/world.worker*', async (route) => {
    if (aborted) return route.continue();
    aborted = true;
    await route.abort();
  });
  await page.goto('/');

  const overlay = page.getByTestId('loading-overlay');
  const retry = page.getByTestId('loading-retry');
  await expect(retry).toBeVisible({ timeout: READY_TIMEOUT });
  await expect(overlay.locator('.error-message')).toContainText('world worker');
  expect(aborted).toBe(true);
  // Focus moves to Retry, the studio stays inert, and the overlay is the only alert.
  await expect(retry).toBeFocused();
  await expect(page.getByTestId('studio-content')).toHaveAttribute('inert', '');
  await expect(page.locator('.error-banner')).toHaveCount(0);

  await retry.click();
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout: READY_TIMEOUT,
  });
  await expect(overlay).toHaveCount(0, { timeout: READY_TIMEOUT });
});

test('a saved-open template picker reopens after loading without taking focus', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  const listbox = page.getByTestId('template-picker-listbox');
  await page.getByTestId('template-picker-trigger').click();
  await expect(listbox).toBeVisible();
  // Let the 250ms debounced save land.
  await page.waitForTimeout(500);
  await page.reload();

  await expect(page.getByTestId('loading-backdrop')).toBeVisible();
  expect(await popoverOpenWhileLoading(page, 'template-picker-listbox')).not.toBe(true);
  await waitForWorld(page);
  await expect(listbox).toBeVisible();
  // Give a deferred focus move (rAF) time to happen before checking it did not.
  await page.waitForTimeout(300);
  expect(
    await listbox.evaluate((el) => el.contains(document.activeElement)),
  ).toBe(false);
});

test('a typed but uncommitted seed is not saved', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  const seed = page.getByTestId('seed-input');
  await expect(seed).toHaveValue('2026');
  await seed.fill('4242'); // input events only: no blur, no Enter
  // Let a 250ms debounced save land, if one was (wrongly) scheduled.
  await page.waitForTimeout(500);
  await page.reload();
  await waitForWorld(page);

  await expect(seed).toHaveValue('2026');
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-seed', '2026');

  // Committing with Enter still generates and saves.
  await seed.fill('4242');
  await seed.press('Enter');
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-seed', '4242', {
    timeout: READY_TIMEOUT,
  });
  await expect(seed).toHaveValue('4242');
});

const IDB_FAILURES: { name: string; init: () => void }[] = [
  {
    name: 'reading indexedDB throws',
    // In Chromium `indexedDB` is an own property of `window`, so stub it there.
    init: () => {
      Object.defineProperty(window, 'indexedDB', {
        get() {
          throw new DOMException('IndexedDB blocked', 'SecurityError');
        },
        configurable: true,
      });
    },
  },
  {
    name: 'indexedDB.open throws',
    init: () => {
      IDBFactory.prototype.open = () => {
        throw new DOMException('IndexedDB blocked', 'SecurityError');
      };
    },
  },
];

for (const failure of IDB_FAILURES) {
  test(`loads with defaults when ${failure.name}`, async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const persistenceWarnings: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'warning' && msg.text().includes('[persistence]')) {
        persistenceWarnings.push(msg.text());
      }
    });

    await page.addInitScript(failure.init);
    await page.goto('/');

    const summary = page.getByTestId('world-summary');
    await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: READY_TIMEOUT });
    await expect(summary).toHaveAttribute('data-template', 'continents');
    await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
    expect(pageErrors).toEqual([]);
    // The persistence layer reached its memory fallback and said so exactly once.
    expect(persistenceWarnings).toHaveLength(1);
  });
}
