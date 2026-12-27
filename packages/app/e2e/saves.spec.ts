// World saves (design 2026-11-27): named worlds kept in the browser's private folder, the Atlas
// footer (Regenerate, Save with its + for a copy, Open, Reset), and world files copied out and in.
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { buildWith, openStudio, regenerate, waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 240_000 });

/** The world shown, as the summary and the map's list of countries and towns name it. */
async function worldShown(page: Page) {
  const summary = await page.getByTestId('world-summary').evaluate((el) => {
    const { seed, template, aspect, rotation, climate, widthKm, bounds, polities, settlements, rivers } = (el as HTMLElement)
      .dataset;
    return { seed, template, aspect, rotation, climate, widthKm, bounds, polities, settlements, rivers };
  });
  const names = await page
    .getByTestId('map-a11y-nav')
    .locator('button[data-map-feature-kind="realm"], button[data-map-feature-kind="city"]')
    .allTextContents();
  return { summary, names: names.map((n) => n.trim()) };
}

/** Names the world in the Atlas title: click it, type, Enter. */
async function nameWorld(page: Page, name: string): Promise<void> {
  await page.getByTestId('world-name').click();
  const input = page.getByTestId('world-name-input');
  await input.fill(name);
  await input.press('Enter');
  await expect(page.getByTestId('world-name')).toHaveText(name);
}

/** The save files, sorted. Read under the app's saves lock, so a save being written is never seen half-made. */
async function savedFiles(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    navigator.locks.request('fantasy-maps-saves', async () => {
      const root = await navigator.storage.getDirectory();
      const dir = (await root.getDirectoryHandle('saves', { create: true })) as unknown as { keys(): AsyncIterable<string> };
      const names: string[] = [];
      for await (const name of dir.keys()) names.push(name);
      return names.sort();
    }),
  );
}

/** The text of the save file `name`, read under the saves lock. */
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

async function downloaded(page: Page, click: () => Promise<unknown>): Promise<{ name: string; text: string }> {
  const download = page.waitForEvent('download');
  await click();
  const d = await download;
  return { name: d.suggestedFilename(), text: await readFile(await d.path(), 'utf8') };
}

const row = (page: Page, id: string) => page.getByTestId(`save-row-${id}`);

/** Saving a world with no name asks for the name first; Escape there saves nothing. */
async function saveTheFirstTime(page: Page): Promise<void> {
  const save = page.getByTestId('save-world');
  const input = page.getByTestId('world-name-input');
  await expect(page.getByTestId('save-copy')).toHaveCount(0);
  await save.click();
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(page.getByTestId('world-name')).toBeFocused();
  expect(await savedFiles(page)).toEqual([]);

  await save.click();
  await input.fill('Élan Vital');
  await save.click();
  await expect(page.getByTestId('world-name')).toHaveText('Élan Vital');
  await expect.poll(() => savedFiles(page)).toEqual(['elan-vital.fantasymap.json']);
  // Saved once, the world can be saved again in place or as a copy.
  await expect(page.getByTestId('save-copy')).toBeVisible();
}

/** Builds a different world, then opens the save: the world shown is unsaved, so the studio asks first. */
async function buildAnotherThenOpenTheSave(page: Page): Promise<void> {
  await regenerate(page, async () => {
    await page.getByTestId('seed-input').fill('77');
    await page.getByTestId('seed-input').press('Enter');
    await page.getByTestId('template-picker-trigger').click();
    await page.getByTestId('template-option-atoll').click();
  });
  await page.getByTestId('open-saves').click();
  await row(page, 'elan-vital').getByTestId('load-save').click();
  await expect(page.getByTestId('confirm-load')).toBeVisible();
  await buildWith(page, () => page.getByTestId('confirm-load').click());
  await expect(page.getByTestId('saves-dialog')).toBeHidden();
}

/** A save copied out to a file and brought back in is a second save with the same contents. */
async function copyOutAndBackIn(page: Page): Promise<void> {
  await page.getByTestId('open-saves').click();
  const out = await downloaded(page, () => row(page, 'elan-vital').getByTestId('download-save').click());
  expect(out.name).toBe('elan-vital.fantasymap.json');
  await buildWith(page, () =>
    page.getByTestId('upload-save').setInputFiles({ name: out.name, mimeType: 'application/json', buffer: Buffer.from(out.text) }),
  );
  await expect.poll(() => savedFiles(page)).toEqual(['elan-vital-2.fantasymap.json', 'elan-vital.fantasymap.json']);
  await page.getByTestId('open-saves').click();
  const back = await downloaded(page, () => row(page, 'elan-vital-2').getByTestId('download-save').click());
  expect(back.text).toBe(out.text);

  await row(page, 'elan-vital-2').getByTestId('delete-save').click();
  await page.getByTestId('confirm-delete').click();
  await expect(row(page, 'elan-vital-2')).toHaveCount(0);
  await expect(row(page, 'elan-vital')).toBeVisible();
  expect(await savedFiles(page)).toEqual(['elan-vital.fantasymap.json']);
  await page.keyboard.press('Escape');
}

test('a world is saved, opened again as it was, copied out and back in, deleted, and reset', async ({ page }) => {
  await openStudio(page);
  // A world changed by hand: the save holds what it was built from and the change.
  await regenerate(page, () => page.getByTestId('climate-band-select').selectOption('subarctic'));
  const saved = await worldShown(page);
  expect(saved.names.length).toBeGreaterThan(0);

  await saveTheFirstTime(page);
  await buildAnotherThenOpenTheSave(page);
  expect(await worldShown(page)).toEqual(saved);
  await expect(page.getByTestId('world-name')).toHaveText('Élan Vital');
  await expect(page.getByTestId('regenerate-dot')).toHaveCount(0);

  // A reload opens the world still tied to its save.
  await page.reload();
  await waitForWorld(page);
  await expect(page.getByTestId('world-name')).toHaveText('Élan Vital');
  await expect(page.getByTestId('save-copy')).toBeVisible();

  await copyOutAndBackIn(page);

  // Reset on a world with changes not saved (here, its name) asks, then builds a world from a new seed.
  await nameWorld(page, 'Renamed');
  await page.getByTestId('new-world').click();
  await expect(page.getByTestId('confirm-reset')).toBeVisible();
  await buildWith(page, () => page.getByTestId('confirm-reset').click());
  const seed = await page.getByTestId('seed-input').inputValue();
  expect(seed).not.toBe(saved.summary.seed);
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-seed', seed);
  await expect(page.getByTestId('world-name')).toHaveText('Atlas');
  await expect(page.getByTestId('save-copy')).toHaveCount(0);
  expect(await savedFiles(page)).toEqual(['elan-vital.fantasymap.json']);
});

// Two tabs share the saves folder. The rules are tested against a stand-in folder in
// test/save-store.test.ts; this is the one run of them on the browser's own folder and locks.
test('a save changed in another tab is followed when moved, and never written over when replaced', async ({
  page,
  context,
}) => {
  // Tab A hears nothing from other tabs (as when it sleeps in the background).
  await page.addInitScript(() => {
    delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  });
  await openStudio(page);
  await nameWorld(page, 'Elder Coast');
  await page.getByTestId('save-world').click();
  await expect.poll(() => savedFiles(page)).toEqual(['elder-coast.fantasymap.json']);

  // Tab A goes to the background, as it does when a second tab opens in front of it: that is when
  // a tab writes down its session. (A test tab is never hidden, so it is told it was.)
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));

  // Tab B opens on the same world, tied to the same save. It renames the save to Other, then saves
  // a changed world as a new Elder Coast, so the file tab A saved to now holds a different world.
  const b = await context.newPage();
  await openStudio(b);
  await expect(b.getByTestId('world-name')).toHaveText('Elder Coast');
  await expect(b.getByTestId('save-copy')).toBeVisible();
  await nameWorld(b, 'Other');
  await b.getByTestId('save-world').click();
  await expect.poll(() => savedFiles(b)).toEqual(['other.fantasymap.json']);
  await regenerate(b, () => b.getByTestId('climate-band-select').selectOption('subarctic'));
  await nameWorld(b, 'Elder Coast');
  await b.getByTestId('save-copy').click();
  await expect.poll(() => savedFiles(b)).toEqual(['elder-coast.fantasymap.json', 'other.fantasymap.json']);
  const worldB = await savedText(b, 'elder-coast.fantasymap.json');

  // A's Save follows its own save (now Other) and moves it to A's name at the next free file; B's is untouched.
  await page.getByTestId('save-world').click();
  await expect.poll(() => savedFiles(page)).toEqual(['elder-coast-2.fantasymap.json', 'elder-coast.fantasymap.json']);
  expect(await savedText(page, 'elder-coast.fantasymap.json')).toBe(worldB);

  // A's save deleted elsewhere and another world stored at its file: Save never writes over the
  // other world; it makes a new save at the next free file.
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
  await expect
    .poll(() => savedFiles(page))
    .toEqual(['elder-coast-2.fantasymap.json', 'elder-coast-3.fantasymap.json', 'elder-coast.fantasymap.json']);
  expect(await savedText(page, 'elder-coast-2.fantasymap.json')).toBe(other);
  expect(await savedText(page, 'elder-coast.fantasymap.json')).toBe(worldB);
});

// A browser that refuses its private folder (a private window, for one) cannot keep saves, but a
// world can still be copied out to a file and brought in from one.
test('when the browser refuses its private folder, saving is off and a world file can still be copied out', async ({ page }) => {
  await page.addInitScript(() => {
    StorageManager.prototype.getDirectory = () =>
      Promise.reject(new DOMException('The operation is insecure.', 'SecurityError'));
  });
  await openStudio(page);
  await expect(page.getByTestId('save-world')).toBeDisabled();
  await expect(page.getByTestId('save-world')).toHaveAttribute('title', "Saving isn't available in this browser");
  await page.getByTestId('open-saves').click();
  await expect(page.getByTestId('upload-save')).toBeEnabled();
  const file = await downloaded(page, () => page.getByTestId('download-current').click());
  expect(JSON.parse(file.text)).toMatchObject({ format: 'fantasy-maps-world' });
});
