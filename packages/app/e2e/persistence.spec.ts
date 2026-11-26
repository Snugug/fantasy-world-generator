import { expect, test, type Page } from '@playwright/test';
import { applySettings, regenerate, waitForWorld } from './helpers.js';

const READY_TIMEOUT = 60_000;
test.describe.configure({ timeout: 180_000 });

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
  await applySettings(page);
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
  await expect(polities).toHaveAttribute('aria-pressed', 'true');
  await polities.click();
  await expect(polities).toHaveAttribute('aria-pressed', 'false');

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
  await expect(page.getByTestId('overlay-toggle-polities')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('biome-info-popover')).toBeVisible();
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-climate', 'subarctic');

  await page.getByTestId('biome-info-button').click();
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
  await page.getByTestId('toggle-generator-panel').click();
  await expect(page.getByTestId('atlas-tab-units')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('distance-unit-imperial')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('temp-unit-fahrenheit')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
});

test('a setting changed but not applied survives a reload, still waiting for Regenerate', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  const summary = page.getByTestId('world-summary');
  const climateBefore = await summary.getAttribute('data-climate');

  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await page.reload();

  await waitForWorld(page);
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
  // The reload restores the world as built, not one built from the changed setting.
  await expect(summary).toHaveAttribute('data-climate', climateBefore!);
  await expect(page.getByTestId('regenerate-dot')).toBeVisible();
  await applySettings(page);
  await expect(summary).toHaveAttribute('data-climate', 'subarctic', { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);
});

test('reload restores the edited world, not a fresh generate from the final settings', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await waitForWorld(page);

  const summary = page.getByTestId('world-summary');
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await applySettings(page);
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
  await expect(polities).toHaveAttribute('aria-pressed', 'true');

  await polities.click();
  await expect(polities).toHaveAttribute('aria-pressed', 'false');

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
  await expect(polities).toHaveAttribute('aria-pressed', 'false');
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

// Design 2026-11-24 (staged world reveal): the map is shown before rail is planned, a toast says
// rail is still being planned, the controls that change the world wait, and the finished world follows.
// How long rail takes against the first tiles varies with the machine, so the page is watched
// from the start and every state it passed through is checked, not one moment.
test('the map is shown before rail is planned, then the finished world arrives', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    interface Seen {
      overlay: boolean;
      shown: boolean;
      finished: boolean;
      pending: string | null;
      regenerateWaits: boolean;
    }
    const seen: Seen[] = [];
    (window as unknown as { __seen: Seen[] }).__seen = seen;
    const read = (): void => {
      const summary = document.querySelector('[data-testid="world-summary"]');
      const pending = document.querySelector('[data-testid="transport-pending"]');
      const regenerate = document.querySelector<HTMLButtonElement>('[data-testid="regenerate"]');
      seen.push({
        overlay: document.querySelector('[data-testid="loading-overlay"]') !== null,
        shown: summary?.getAttribute('data-map-shown') === 'true',
        finished: summary?.hasAttribute('data-settlements') ?? false,
        pending: pending ? pending.getAttribute('aria-label') : null,
        regenerateWaits: regenerate?.disabled ?? false,
      });
    };
    new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true });
  });
  await page.goto('/');

  const summary = page.getByTestId('world-summary');
  await expect(summary).toHaveAttribute('data-settlements', /^\d+$/, { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout: READY_TIMEOUT });
  await expect(page.getByTestId('transport-pending')).toHaveCount(0);
  await expect(page.getByTestId('regenerate')).toBeEnabled();

  const seen = await page.evaluate(
    () =>
      (window as unknown as { __seen: Array<{ overlay: boolean; shown: boolean; finished: boolean; pending: string | null; regenerateWaits: boolean }> })
        .__seen,
  );
  const unfinished = seen.filter((s) => s.shown && !s.finished);
  // The map was shown while the world was not yet finished.
  expect(unfinished.length).toBeGreaterThan(0);
  // Whenever the unfinished map was uncovered, the toast said so and Regenerate waited.
  const uncovered = unfinished.filter((s) => !s.overlay);
  expect(uncovered.filter((s) => s.pending !== 'Planning railways')).toEqual([]);
  expect(uncovered.filter((s) => !s.regenerateWaits)).toEqual([]);
  // The toast never outlived the planning.
  expect(seen.filter((s) => s.finished && s.pending !== null)).toEqual([]);
});

// World cache (owner, 2026-11-25): opening the studio again shows the saved world without building
// it again. The generator reports each stage it runs as a performance mark, so a page that built
// nothing has no mark for the first stage.
test('a reload opens the saved world without generating it again, edits included', async ({ page }) => {
  test.setTimeout(300_000);
  const builtAWorld = () =>
    page.evaluate(() => performance.getEntriesByType('mark').some((m) => m.name === 'fm:stage:mesh:start'));
  const summaryOf = () =>
    page.getByTestId('world-summary').evaluate((el) => {
      const { settlements, polities, rivers, bounds, widthKm, climate, rotation } = (el as HTMLElement).dataset;
      return { settlements, polities, rivers, bounds, widthKm, climate, rotation };
    });
  // The worker writes a finished world to the cache a moment after it is shown.
  const KEPT_AFTER_MS = 4_000;

  await page.goto('/');
  await waitForWorld(page);
  expect(await builtAWorld()).toBe(true);
  const made = await summaryOf();
  await page.waitForTimeout(KEPT_AFTER_MS);

  await page.reload();
  await waitForWorld(page);
  expect(await builtAWorld()).toBe(false);
  expect(await summaryOf()).toEqual(made);

  // Going back to settings built before opens that world too: only the new seed's world is built.
  const worldsBuilt = () =>
    page.evaluate(() => performance.getEntriesByType('mark').filter((m) => m.name === 'fm:stage:mesh:start').length);
  const seed = page.getByTestId('seed-input');
  await seed.fill('4242');
  await regenerate(page, () => seed.press('Enter'));
  expect(await worldsBuilt()).toBe(1);
  await seed.fill('2026');
  await regenerate(page, () => seed.press('Enter'));
  expect(await worldsBuilt()).toBe(1);
  expect(await summaryOf()).toEqual(made);

  // An edited world is kept as edited.
  await regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subarctic'));
  const edited = await summaryOf();
  expect(edited.climate).toBe('subarctic');
  await page.waitForTimeout(KEPT_AFTER_MS);

  await page.reload();
  await waitForWorld(page);
  expect(await builtAWorld()).toBe(false);
  expect(await summaryOf()).toEqual(edited);
});

test('compact overlay on climate change', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);

  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await applySettings(page);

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
  await regenerate(page, () => seed.press('Enter'));
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-seed', '4242');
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
