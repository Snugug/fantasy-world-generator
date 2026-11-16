import { expect, test, type Page } from '@playwright/test';

const READY_TIMEOUT = 60_000;

/** Wait until the world is generated and the loading overlay is gone. */
async function waitForWorld(page: Page): Promise<void> {
  await expect(page.getByTestId('world-summary')).toContainText('settlements', {
    timeout: READY_TIMEOUT,
  });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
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

  await page.getByTestId('distance-unit-imperial').click();
  await page.getByTestId('temp-unit-fahrenheit').click();
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('biome-info-button').click();
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();

  // Let the 250ms debounced save land.
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.getByTestId('world-summary')).toContainText('settlements', {
    timeout: READY_TIMEOUT,
  });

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
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic');

  await page.getByTestId('close-biome-info').click();
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
  await page.getByTestId('toggle-generator-panel').click();
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
});

test('change setting then reload immediately restores it', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await page.reload();

  await expect(page.getByTestId('world-summary')).toContainText('settlements', {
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
  const before = (await summary.textContent())?.trim();
  const boundsBefore = await summary.getAttribute('data-bounds');

  // Let the 250ms debounced save land.
  await page.waitForTimeout(500);
  await page.reload();
  await waitForWorld(page);

  await expect(summary).toHaveAttribute('data-climate', 'subarctic');
  expect((await summary.textContent())?.trim()).toBe(before);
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

  await expect(page.getByTestId('world-summary')).toContainText('settlements', {
    timeout: READY_TIMEOUT,
  });
  await expect(overlay).toHaveCount(0, { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('loading-backdrop')).toHaveCount(0);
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

  await retry.click();
  await expect(page.getByTestId('world-summary')).toContainText('settlements', {
    timeout: READY_TIMEOUT,
  });
  await expect(overlay).toHaveCount(0, { timeout: READY_TIMEOUT });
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
    await expect(summary).toContainText('settlements', { timeout: READY_TIMEOUT });
    await expect(summary).toHaveAttribute('data-template', 'continents');
    await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
    expect(pageErrors).toEqual([]);
    // The persistence layer reached its memory fallback and said so exactly once.
    expect(persistenceWarnings).toHaveLength(1);
  });
}
