import { expect, type Page } from '@playwright/test';

/** Generation can take tens of seconds under swiftshader with parallel workers. */
export const WORLD_READY_TIMEOUT = 90_000;

/** Wait until a world is generated and the loading overlay (which makes the studio inert) is gone. */
export async function waitForWorld(page: Page, timeout = WORLD_READY_TIMEOUT): Promise<void> {
  await expect(page.getByTestId('world-summary')).toHaveAttribute('data-settlements', /^\d+$/, {
    timeout,
  });
  await expect(page.getByTestId('loading-overlay')).toHaveCount(0, { timeout });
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
  action: () => Promise<void>,
  timeout = WORLD_READY_TIMEOUT,
): Promise<void> {
  const started = page.getByTestId('loading-overlay').waitFor({ state: 'attached', timeout });
  await action();
  await applySettings(page);
  await started;
  await waitForWorld(page, timeout);
}
