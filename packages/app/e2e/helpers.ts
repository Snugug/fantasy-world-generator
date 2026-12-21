import { expect, type Page } from '@playwright/test';

/** Generation can take tens of seconds under swiftshader with parallel workers. */
export const WORLD_READY_TIMEOUT = 90_000;

/**
 * Wait until the loading overlay (which makes the studio inert) is gone and the world on screen is
 * shown. The overlay first: while it is up the summary may still describe the world before, and
 * once it is gone the summary describes the new one.
 */
export async function waitForWorld(page: Page, timeout = WORLD_READY_TIMEOUT): Promise<void> {
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout });
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout,
  });
  // On a fresh page load, the first check can resolve before bootSession mounts <App> and shows
  // the loading overlay; re-confirm the overlay is gone and the studio is interactive (not inert).
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout });
  await expect(page.getByTestId('studio-content')).not.toHaveAttribute('inert', { timeout });
}

/** Apply changed settings with the Atlas's Regenerate button (changing a setting never rebuilds the world). */
export async function applySettings(page: Page): Promise<void> {
  await page.getByTestId('regenerate').click();
}

/**
 * Change settings with `action`, press Regenerate, and wait for that regeneration to finish. The
 * overlay listener is armed before the action, so an already-satisfied summary attribute
 * cannot make the wait resolve before the new world lands.
 */
export async function regenerate(
  page: Page,
  action: () => Promise<unknown>,
  timeout = WORLD_READY_TIMEOUT,
): Promise<void> {
  const started = page.getByTestId('loading-overlay').waitFor({ state: 'attached', timeout });
  await action();
  await applySettings(page);
  await started;
  await waitForWorld(page, timeout);
}

/** Latest `savedAt` timestamp in `fantasy-maps-world-cache` (0 if empty). */
export async function latestCachedWorldTimestamp(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open('fantasy-maps-world-cache');
        // The app has not made this database yet: do not make an empty one in its place.
        req.onupgradeneeded = () => req.transaction?.abort();
        req.onerror = () => resolve(0);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('worlds')) {
            db.close();
            resolve(0);
            return;
          }
          const getAll = db.transaction('worlds', 'readonly').objectStore('worlds').getAll();
          getAll.onsuccess = () => {
            const rows = (getAll.result as Array<{ savedAt?: number }>) ?? [];
            const max = rows.reduce((m, r) => Math.max(m, r.savedAt ?? 0), 0);
            db.close();
            resolve(max);
          };
          getAll.onerror = () => {
            db.close();
            resolve(0);
          };
        };
      }),
  );
}
