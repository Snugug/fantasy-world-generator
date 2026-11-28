import { readFile } from 'node:fs/promises';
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

// Storage that is blocked or refuses to open never shows or writes defaults without telling the
// user (spec §6.1): the studio asks, and starting a new world is the user's choice.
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
  test(`asks before starting a new world when ${failure.name}`, async ({ page }) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.addInitScript(failure.init);
    await page.goto('/');

    await expect(page.getByRole('alert')).toContainText(
      'Your saved session could not be opened: IndexedDB blocked',
    );
    await expect(page.getByTestId('world-summary')).toHaveCount(0);
    await page.getByRole('button', { name: 'Start a new world' }).click();
    await waitForWorld(page);
    await expect(page.getByTestId('world-summary')).toHaveAttribute('data-template', 'continents');
    expect(pageErrors).toEqual([]);
  });
}

// World saves (design 2026-11-27): named worlds in OPFS, the Atlas footer, and New world.

/** The world shown, as the summary and the map's accessible list of realms and cities name it. */
async function worldShown(page: Page) {
  const summary = await page.getByTestId('world-summary').evaluate((el) => {
    const { seed, template, aspect, rotation, climate, widthKm, bounds, polities, settlements, rivers } =
      (el as HTMLElement).dataset;
    return { seed, template, aspect, rotation, climate, widthKm, bounds, polities, settlements, rivers };
  });
  const names = await page
    .getByTestId('map-a11y-nav')
    .locator('button[data-map-feature-kind="realm"], button[data-map-feature-kind="city"]')
    .allTextContents();
  return { summary, names: names.map((n) => n.trim()) };
}

/** Runs `action`, which starts a new world (or a load), and waits for that world to finish. */
async function buildWith(page: Page, action: () => Promise<unknown>): Promise<void> {
  const started = page
    .getByTestId('loading-overlay')
    .waitFor({ state: 'attached', timeout: READY_TIMEOUT });
  await action();
  await started;
  await waitForWorld(page);
}

async function saveRowIds(page: Page): Promise<string[]> {
  return page
    .getByTestId('saves-dialog')
    .locator('[data-testid^="save-row-"]')
    .evaluateAll((rows) =>
      rows.map((r) => r.getAttribute('data-testid')!.slice('save-row-'.length)),
    );
}

/** Names the world in the Atlas title: click it, type, Enter. */
async function nameWorld(page: Page, name: string): Promise<void> {
  await page.getByTestId('world-name').click();
  const input = page.getByTestId('world-name-input');
  await input.fill(name);
  await input.press('Enter');
  await expect(page.getByTestId('world-name')).toHaveText(name);
}

/**
 * The save files in OPFS, sorted. Read under the app's saves lock, as the app reads them, so a
 * save being written is never seen half-made.
 */
async function savedFiles(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    navigator.locks.request('fantasy-maps-saves', async () => {
      const root = await navigator.storage.getDirectory();
      const dir = (await root.getDirectoryHandle('saves', { create: true })) as unknown as {
        keys(): AsyncIterable<string>;
      };
      const names: string[] = [];
      for await (const name of dir.keys()) names.push(name);
      return names.sort();
    }),
  );
}

/** The text of the save file `name` in OPFS, read under the saves lock. */
async function savedText(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (file) =>
      navigator.locks.request('fantasy-maps-saves', async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('saves');
        return (await (await dir.getFileHandle(file)).getFile()).text();
      }),
    name,
  );
}

/**
 * Saves the world shown as a new save named `name` (the footer's Save, or its + when the world
 * already has a save), then opens the Saves dialog; returns the new save's id.
 */
async function saveAs(page: Page, name: string): Promise<string> {
  const dialog = page.getByTestId('saves-dialog');
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  const before = await savedFiles(page);
  await nameWorld(page, name);
  const copy = page.getByTestId('save-copy');
  await ((await copy.count()) > 0 ? copy : page.getByTestId('save-world')).click();
  await expect.poll(async () => (await savedFiles(page)).length).toBe(before.length + 1);
  const file = (await savedFiles(page)).find((f) => !before.includes(f))!;
  await page.getByTestId('open-saves').click();
  await expect(dialog).toBeVisible();
  return file.slice(0, -'.fantasymap.json'.length);
}

async function downloaded(
  page: Page,
  click: () => Promise<unknown>,
): Promise<{ name: string; text: string }> {
  const download = page.waitForEvent('download');
  await click();
  const d = await download;
  return { name: d.suggestedFilename(), text: await readFile(await d.path(), 'utf8') };
}

test('save, build another world, load: same world', async ({ page }) => {
  test.setTimeout(360_000);
  await page.goto('/');
  await waitForWorld(page);
  // An edited world: the save holds its base generate and the in-place edit.
  await regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subarctic'));
  const saved = await worldShown(page);
  expect(saved.names.length).toBeGreaterThan(0);

  const id = await saveAs(page, 'Alpha');
  await expect(page.getByTestId(`save-row-${id}`)).toContainText('Alpha');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('saves-dialog')).toBeHidden();

  await buildWith(page, () => page.getByTestId('new-world').click());
  expect((await worldShown(page)).summary.seed).not.toBe(saved.summary.seed);

  await page.getByTestId('open-saves').click();
  const row = page.getByTestId(`save-row-${id}`);
  await row.getByTestId('load-save').click();
  // The world shown is not saved: loading asks first, inside the dialog.
  await expect(row).toContainText('Discard the current world?');
  await buildWith(page, () => row.getByTestId('confirm-load').click());
  await expect(page.getByTestId('saves-dialog')).toBeHidden();

  expect(await worldShown(page)).toEqual(saved);
  await expect(page.getByTestId('seed-input')).toHaveValue(saved.summary.seed!);
  await expect(page.getByTestId('climate-band-select')).toHaveValue('subarctic');
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);
});

test('same settings in a different order give the same world', async ({ page, browser }) => {
  test.setTimeout(420_000);
  const worldsBuilt = (p: Page) =>
    p.evaluate(() => performance.getEntriesByType('mark').filter((m) => m.name === 'fm:stage:mesh:start').length);

  // A: Width, Regenerate, then Latitude, Regenerate.
  await page.goto('/');
  await waitForWorld(page);
  await regenerate(page, () => page.getByTestId('map-width-slider').fill('6000'));
  await regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subtropical'));
  const a = await worldShown(page);
  expect(a.summary.widthKm).toBe('6000');
  expect(a.summary.climate).toBe('subtropical');

  // B, with storage of its own (nothing kept from A): both settings, then one Regenerate.
  const { baseURL, viewport } = test.info().project.use;
  const context = await browser.newContext({ baseURL, viewport });
  try {
    const b = await context.newPage();
    await b.goto('/');
    await waitForWorld(b);
    expect(await worldsBuilt(b)).toBe(1);
    await regenerate(b, async () => {
      await b.getByTestId('climate-band-select').selectOption('subtropical');
      await b.getByTestId('map-width-slider').fill('6000');
    });
    expect(await worldShown(b)).toEqual(a);
  } finally {
    await context.close();
  }
});

test('download then upload makes an identical save', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await waitForWorld(page);
  const id = await saveAs(page, 'Round trip');
  const first = await downloaded(page, () =>
    page.getByTestId(`save-row-${id}`).getByTestId('download-save').click(),
  );
  expect(first.name).toBe('round-trip.fantasymap.json');
  expect(JSON.parse(first.text)).toMatchObject({ format: 'fantasy-maps-world', formatVersion: 1 });

  await buildWith(page, () =>
    page.getByTestId('upload-save').setInputFiles({
      name: first.name,
      mimeType: 'application/json',
      buffer: Buffer.from(first.text),
    }),
  );
  if (!(await page.getByTestId('saves-dialog').isVisible())) {
    await page.getByTestId('open-saves').click();
  }
  const ids = await saveRowIds(page);
  expect(ids).toHaveLength(2);
  const uploaded = ids.find((i) => i !== id)!;
  const second = await downloaded(page, () =>
    page.getByTestId(`save-row-${uploaded}`).getByTestId('download-save').click(),
  );
  expect(second.text).toBe(first.text);
});

test('a save is renamed and deleted from the Saves dialog', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  const id = await saveAs(page, 'Draft');
  const draft = page.getByTestId(`save-row-${id}`);
  await draft.getByTestId('rename-save').click();
  await draft.getByRole('textbox').fill('Final');
  await draft.getByRole('textbox').press('Enter');
  // The save moves to its new name's file; the world it is the save of takes the name too.
  const row = page.getByTestId('save-row-final');
  await expect(row).toContainText('Final');
  expect(await savedFiles(page)).toEqual(['final.fantasymap.json']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('world-name')).toHaveText('Final');
  await page.getByTestId('open-saves').click();
  await row.getByTestId('delete-save').click();
  await expect(row).toContainText('Delete this save?');
  await row.getByTestId('confirm-delete').click();
  await expect(row).toHaveCount(0);
});

test('a world renamed in its title is unsaved: opening a save asks first, and Save writes the name', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  const id = await saveAs(page, 'Alpha');
  await page.keyboard.press('Escape');
  await nameWorld(page, 'Beta');

  await page.getByTestId('open-saves').click();
  const row = page.getByTestId(`save-row-${id}`);
  await row.getByTestId('load-save').click();
  await expect(row).toContainText('Discard the current world?');
  await row.getByTestId('cancel-confirm').click();
  await page.keyboard.press('Escape');

  await page.getByTestId('save-world').click();
  await expect.poll(() => savedFiles(page)).toEqual(['beta.fantasymap.json']);
});


test("a save changed in another tab is followed when moved, and never written over when replaced", async ({
  page,
  context,
}) => {
  test.setTimeout(420_000);
  // Tab A hears nothing from other tabs (as when it sleeps in the background).
  await page.addInitScript(() => {
    delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  });
  await page.goto('/');
  await waitForWorld(page);
  await nameWorld(page, 'Elder Coast');
  await page.getByTestId('save-world').click();
  await expect.poll(() => savedFiles(page)).toEqual(['elder-coast.fantasymap.json']);

  // Tab B renames that save to Other, then saves a new world named Elder Coast at its old file.
  const b = await context.newPage();
  await b.goto('/');
  await waitForWorld(b);
  await b.getByTestId('open-saves').click();
  const row = b.getByTestId('save-row-elder-coast');
  await row.getByTestId('rename-save').click();
  await row.getByRole('textbox').fill('Other');
  await row.getByRole('textbox').press('Enter');
  await expect(b.getByTestId('save-row-other')).toBeVisible();
  await b.keyboard.press('Escape');
  await buildWith(b, () => b.getByTestId('new-world').click());
  await nameWorld(b, 'Elder Coast');
  await b.getByTestId('save-world').click();
  await expect
    .poll(() => savedFiles(b))
    .toEqual(['elder-coast.fantasymap.json', 'other.fantasymap.json']);
  const worldB = await savedText(b, 'elder-coast.fantasymap.json');

  // A's Save follows its own save to Other (moved to its name's next free file); B's is untouched.
  await page.getByTestId('save-world').click();
  await expect
    .poll(() => savedFiles(page))
    .toEqual(['elder-coast-2.fantasymap.json', 'elder-coast.fantasymap.json']);
  expect(await savedText(page, 'elder-coast.fantasymap.json')).toBe(worldB);
  await expect(page.getByTestId('world-name')).toHaveText('Elder Coast');

  // A's save deleted elsewhere and another save stored at its file: Save writes nothing over,
  // says so, and offers a new copy.
  const other = worldB.replace(/"uuid": "[^"]+"/, '"uuid": "00000000-0000-4000-8000-000000000000"');
  expect(other).not.toBe(worldB);
  await b.evaluate(
    (text) =>
      navigator.locks.request('fantasy-maps-saves', async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('saves');
        await dir.removeEntry('elder-coast-2.fantasymap.json');
        const file = await dir.getFileHandle('elder-coast-2.fantasymap.json', { create: true });
        const w = await file.createWritable();
        await w.write(text);
        await w.close();
      }),
    other,
  );
  await page.getByTestId('save-world').click();
  const notice = page.getByTestId('save-link-notice');
  await expect(notice).toBeVisible();
  expect(await savedText(page, 'elder-coast-2.fantasymap.json')).toBe(other);
  expect(await savedText(page, 'elder-coast.fantasymap.json')).toBe(worldB);
  await page.getByTestId('save-link-copy').click();
  await expect
    .poll(() => savedFiles(page))
    .toEqual(['elder-coast-2.fantasymap.json', 'elder-coast-3.fantasymap.json', 'elder-coast.fantasymap.json']);
  await expect(notice).toHaveCount(0);
  expect(await savedText(page, 'elder-coast-2.fantasymap.json')).toBe(other);
  expect(await savedText(page, 'elder-coast.fantasymap.json')).toBe(worldB);
});

test('footer offers Regenerate, Save and Open', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await waitForWorld(page);
  const footer = page.getByTestId('atlas-footer');
  const save = footer.getByTestId('save-world');
  const copy = footer.getByTestId('save-copy');
  const title = page.getByTestId('world-name');
  const footerButtons = () =>
    footer
      .getByRole('button')
      .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? b.textContent!.trim()));

  // Every footer control (Regenerate, the Save group, Open), borders included, is one height.
  const controlHeights = () =>
    footer.evaluate((f) => [...f.children].map((c) => c.getBoundingClientRect().height));
  const oneHeight = async () => {
    const heights = await controlHeights();
    expect(heights).toHaveLength(3);
    expect(new Set(heights).size).toBe(1);
  };

  // A world with no save: Regenerate, one Save, Open; the title is the panel's name.
  expect(await footerButtons()).toEqual(['Regenerate', 'Save this world', 'Open a saved world']);
  await oneHeight();
  // Save and Open carry their word beside the icon (the icon's ligature is lowercase).
  await expect(save).toContainText('Save');
  await expect(footer.getByTestId('open-saves')).toContainText('Open');
  await expect(copy).toHaveCount(0);
  await expect(title).toHaveText('Atlas');

  // Save asks for the world's name in the title; Escape cancels the save.
  await save.click();
  const input = page.getByTestId('world-name-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveAttribute('placeholder', 'Name this world');
  await input.press('Escape');
  await expect(title).toHaveText('Atlas');
  expect(await savedFiles(page)).toEqual([]);

  // Naming it completes the save, under the name's slug.
  await save.click();
  await input.fill('Élan Vital');
  await input.press('Enter');
  await expect(title).toHaveText('Élan Vital');
  await expect(title).toBeFocused();
  await expect.poll(() => savedFiles(page)).toEqual(['elan-vital.fantasymap.json']);
  await page.getByTestId('open-saves').click();
  await expect(page.getByTestId('save-row-elan-vital')).toContainText('Élan Vital');
  await page.keyboard.press('Escape');

  // Now it has a save: Save | + .
  await expect(save).toHaveAttribute('aria-label', 'Save this world');
  await expect(copy).toHaveAttribute('aria-label', 'Save a new copy');
  expect(await footerButtons()).toEqual([
    'Regenerate',
    'Save this world',
    'Save a new copy',
    'Open a saved world',
  ]);
  await oneHeight();

  // Save overwrites that save.
  const savedAt = async () =>
    (JSON.parse(await savedText(page, 'elan-vital.fantasymap.json')) as { savedAt: string }).savedAt;
  const first = await savedAt();
  await save.click();
  await expect.poll(savedAt).not.toBe(first);
  expect(await savedFiles(page)).toEqual(['elan-vital.fantasymap.json']);

  // + makes a new copy, which is the world's save from then on.
  await copy.click();
  await expect
    .poll(() => savedFiles(page))
    .toEqual(['elan-vital-2.fantasymap.json', 'elan-vital.fantasymap.json']);
  await page.getByTestId('open-saves').click();
  await expect(page.locator('[data-testid^="save-row-"]')).toHaveCount(2);
  await expect(page.getByTestId('save-row-elan-vital-2')).toHaveClass(/current/);
  await page.keyboard.press('Escape');

  // The name is part of the session.
  await page.reload();
  await waitForWorld(page);
  await expect(title).toHaveText('Élan Vital');
  await expect(copy).toBeVisible();

  // A new world has no name and no save yet.
  await buildWith(page, () => page.getByTestId('new-world').click());
  await expect(title).toHaveText('Atlas');
  await expect(copy).toHaveCount(0);

  // Asked for a name, pressing Save again (not Enter) makes one save, not two.
  await save.click();
  await input.fill('Second');
  await save.click();
  await expect(title).toHaveText('Second');
  await expect(copy).toBeVisible();
  await expect(save).toBeEnabled();
  expect((await savedFiles(page)).filter((f) => f.startsWith('second'))).toEqual(['second.fantasymap.json']);

  // A named world with no save, saved with a double click: one save.
  await buildWith(page, () => page.getByTestId('new-world').click());
  await title.click();
  await input.fill('Third');
  await input.press('Escape');
  await expect(title).toHaveText('Atlas');
  await expect(title).toBeFocused();
  await nameWorld(page, 'Third');
  await save.dblclick();
  await expect(copy).toBeVisible();
  await expect(save).toBeEnabled();
  expect((await savedFiles(page)).filter((f) => f.startsWith('third'))).toEqual(['third.fantasymap.json']);
});

test('footer Regenerate is on every Atlas tab', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  const footer = page.getByTestId('atlas-footer');
  for (const tab of ['geography', 'realms', 'units']) {
    await page.getByTestId(`atlas-tab-${tab}`).click();
    await expect(footer.getByTestId('regenerate')).toBeVisible();
    await expect(footer.getByTestId('regenerate')).toHaveText('Regenerate');
    await expect(footer.getByTestId('save-world')).toBeVisible();
    await expect(footer.getByTestId('open-saves')).toBeVisible();
    // Outside the tab panel, so switching tabs never moves it.
    await expect(page.locator('#atlas-tabpanel [data-testid="atlas-footer"]')).toHaveCount(0);
  }
  // A setting waiting to be applied emphasizes Regenerate.
  await page.getByTestId('atlas-tab-geography').click();
  await expect(page.getByTestId('regenerate')).toHaveAttribute('data-needed', 'false');
  await page.getByTestId('climate-band-select').selectOption('subarctic');
  await expect(page.getByTestId('regenerate')).toHaveAttribute('data-needed', 'true');
});

test('New world changes the seed and rebuilds', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await waitForWorld(page);
  const summary = page.getByTestId('world-summary');
  const before = await summary.getAttribute('data-seed');
  await buildWith(page, () => page.getByTestId('new-world').click());
  const seed = await page.getByTestId('seed-input').inputValue();
  expect(seed).not.toBe(before);
  await expect(summary).toHaveAttribute('data-seed', seed);
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);
});

// Without OPFS, with an OPFS the browser refuses (e.g. a private window), or without Web Locks
// (nothing would stop two tabs writing one file), saving is unavailable.
for (const [label, init] of [
  [
    'without Web Locks',
    () => {
      delete (Navigator.prototype as { locks?: unknown }).locks;
    },
  ],
  [
    'without OPFS',
    () => {
      delete (StorageManager.prototype as { getDirectory?: unknown }).getDirectory;
    },
  ],
  [
    'when OPFS access is refused',
    () => {
      StorageManager.prototype.getDirectory = () =>
        Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
    },
  ],
] as const) {
  test(`saves controls disabled ${label}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.addInitScript(init);
    await page.goto('/');
    await waitForWorld(page);
    const unavailable = "Saving isn't available in this browser";
    await expect(page.getByTestId('save-world')).toBeDisabled();
    await expect(page.getByTestId('save-world')).toHaveAttribute('title', unavailable);
    await page.getByTestId('open-saves').click();
    await expect(page.getByTestId('saves-dialog')).toBeVisible();
    await expect(page.getByTestId('upload-save')).toBeDisabled();
    // The world shown can still leave as a file.
    const file = await downloaded(page, () => page.getByTestId('download-current').click());
    expect(JSON.parse(file.text)).toMatchObject({ format: 'fantasy-maps-world', formatVersion: 1 });
  });
}

test('idle worker crash offers Retry', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const Native = window.Worker;
    const worlds: Worker[] = [];
    (window as unknown as { __worldWorkers: Worker[] }).__worldWorkers = worlds;
    window.Worker = class extends Native {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        if (String(url).includes('world.worker')) worlds.push(this);
      }
    };
  });
  await page.goto('/');
  await waitForWorld(page);
  const before = await page.getByTestId('world-summary').getAttribute('data-seed');
  await page.evaluate(() => {
    const worlds = (window as unknown as { __worldWorkers: Worker[] }).__worldWorkers;
    worlds.at(-1)!.dispatchEvent(new ErrorEvent('error', { message: 'test crash', cancelable: true }));
  });
  const retry = page.getByTestId('loading-retry');
  await expect(retry).toBeVisible({ timeout: READY_TIMEOUT });
  await retry.click();
  await waitForWorld(page);
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-seed', before!);
});
