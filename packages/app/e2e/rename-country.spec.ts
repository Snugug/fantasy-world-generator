import { expect, test } from './fixtures.js';
import { waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 300_000 });

const WORLD_TIMEOUT = 210_000;

// Issue #44: a name given to a country by hand is part of the world, so it is still there after a reload.
test('a renamed country keeps its name after a reload', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const realm = page.locator('button[data-map-feature-kind="realm"]').first();
  const realmId = (await realm.getAttribute('data-map-feature-id'))!;
  const generated = ((await realm.textContent()) ?? '').trim();
  await realm.focus();
  const title = page.getByTestId('inspector-title');
  await expect(title).toHaveText(generated);

  await page.getByTestId('inspector-rename').click();
  const input = page.getByTestId('inspector-title-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(generated);
  await input.fill('Aldmoor Reach');
  await input.press('Enter');

  // The map is not rebuilt: the inspector stays open on the country, now under its new name.
  await expect(title).toHaveText('Aldmoor Reach');
  await expect(page.getByTestId('feature-inspector')).toBeVisible();
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0);

  const renamed = page.locator(`button[data-map-feature-id="${realmId}"]`);
  await expect(renamed).toHaveText('Aldmoor Reach');

  // A name with letters the map has not drawn yet: its labels are made again, still no rebuild.
  await page.getByTestId('inspector-rename').click();
  await input.fill('Ærømark Ŧing');
  await input.press('Enter');
  await expect(title).toHaveText('Ærømark Ŧing');
  await expect(page.getByTestId('feature-inspector')).toBeVisible();
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0);
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-pending-tiles', '0');

  await page.reload();
  await waitForWorld(page, WORLD_TIMEOUT);
  await expect(renamed).toHaveText('Ærømark Ŧing');
  await renamed.focus();
  await expect(title).toHaveText('Ærømark Ŧing');
  await expect(page.getByTestId('inspector-rename')).toHaveAttribute('title', `Renamed from ${generated}`);
});

test('Escape leaves the country its name and the inspector open', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const realm = page.locator('button[data-map-feature-kind="realm"]').first();
  const generated = ((await realm.textContent()) ?? '').trim();
  await realm.focus();
  await page.getByTestId('inspector-rename').click();
  const input = page.getByTestId('inspector-title-input');
  await input.fill('Never Kept');
  await input.press('Escape');

  await expect(input).toHaveCount(0);
  await expect(page.getByTestId('feature-inspector')).toBeVisible();
  await expect(page.getByTestId('inspector-title')).toHaveText(generated);
  await expect(realm).toHaveText(generated);
});
