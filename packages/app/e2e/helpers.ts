import { expect, type Locator, type Page } from '@playwright/test';

/** A world built from nothing under software drawing, with other tests running beside it. */
export const WORLD_READY_TIMEOUT = 120_000;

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

/** Opens the studio on the world the warm profile keeps. */
export async function openStudio(page: Page): Promise<void> {
  await page.goto('/');
  await waitForWorld(page);
}

/**
 * Runs `action`, which starts a world being built or opened, and waits for that world. The wait
 * for the overlay is armed before the action, so a summary left from the world before cannot end
 * the wait early.
 */
export async function buildWith(page: Page, action: () => Promise<unknown>): Promise<void> {
  const started = page.getByTestId('loading-overlay').waitFor({ state: 'attached', timeout: WORLD_READY_TIMEOUT });
  await action();
  await started;
  await waitForWorld(page);
}

/** Changes settings with `action`, then applies them with the Atlas's Regenerate button and waits for the world. */
export async function regenerate(page: Page, action: () => Promise<unknown>): Promise<void> {
  await buildWith(page, async () => {
    await action();
    await page.getByTestId('regenerate').click();
  });
}

/** When the newest kept world was stored (0 if none): it moves on once a newly built world is kept. */
export async function latestKeptWorldTime(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open('fantasy-maps-world-cache');
        // The app has not made this database yet: do not make an empty one in its place.
        req.onupgradeneeded = () => req.transaction?.abort();
        req.onerror = () => resolve(0);
        req.onsuccess = () => {
          const db = req.result;
          const all = db.transaction('worlds', 'readonly').objectStore('worlds').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(Math.max(0, ...(all.result as { savedAt?: number }[]).map((r) => r.savedAt ?? 0)));
          };
        };
      }),
  );
}

/** Runs `action`, which builds a world, and waits until that world is kept for the next visit. */
export async function buildAndKeep(page: Page, action: () => Promise<unknown>): Promise<void> {
  const before = await latestKeptWorldTime(page);
  await action();
  await expect.poll(() => latestKeptWorldTime(page), { timeout: 15_000 }).toBeGreaterThan(before);
}

/** Collects what the page throws and logs as errors; `expectNone` fails the test if there were any. */
export function watchForErrors(page: Page): { expectNone(): void } {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // The web fonts are fetched from the network, which a test machine may not have.
    if (/fonts\.(googleapis|gstatic)\.com/.test(msg.location().url ?? '')) return;
    errors.push(msg.text());
  });
  return { expectNone: () => expect(errors).toEqual([]) };
}

/** Waits until every tile the view needs is drawn. */
export async function tilesSettled(page: Page): Promise<void> {
  await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-pending-tiles', '0', { timeout: 60_000 });
}

/**
 * How many clearly different colours a 13x13 grid over the middle of the drawn map has. A map
 * that failed to draw is one flat colour.
 */
export async function coloursDrawn(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const capture = (window as unknown as { __fmgCaptureRgba: () => Promise<{ width: number; height: number; rgba: Uint8Array }> })
      .__fmgCaptureRgba;
    const { width: w, height: h, rgba } = await capture();
    const colours = new Set<string>();
    for (let gx = 1; gx <= 13; gx++) {
      for (let gy = 1; gy <= 13; gy++) {
        const off = (Math.floor((h * (2 + gy)) / 18) * w + Math.floor((w * (2 + gx)) / 18)) * 4;
        colours.add(`${rgba[off]! >> 3},${rgba[off + 1]! >> 3},${rgba[off + 2]! >> 3}`);
      }
    }
    return colours.size;
  });
}

/** Where the capital the map can show clear of the panels is drawn, in canvas pixels. */
export async function capitalOnScreen(canvas: Locator): Promise<{ x: number; y: number }> {
  await expect(canvas).toHaveAttribute('data-capital-screen-x', /.+/);
  return {
    x: Number(await canvas.getAttribute('data-capital-screen-x')),
    y: Number(await canvas.getAttribute('data-capital-screen-y')),
  };
}

/** The camera, as the map reports it. */
export async function cameraOf(canvas: Locator): Promise<{ lon: number; lat: number; zoom: number }> {
  return {
    lon: Number(await canvas.getAttribute('data-center-lon')),
    lat: Number(await canvas.getAttribute('data-center-lat')),
    zoom: Number(await canvas.getAttribute('data-zoom')),
  };
}

/** The trimmed text of `locator`. */
export async function textOf(locator: Locator): Promise<string> {
  return ((await locator.textContent()) ?? '').trim();
}
