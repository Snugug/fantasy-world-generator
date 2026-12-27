// A first visit, on a browser that has never opened the studio: nothing is kept, so the world is
// built in front of the visitor.
import { coldTest, expect } from './fixtures.js';
import { cameraOf, capitalOnScreen, coloursDrawn, tilesSettled, waitForWorld, watchForErrors } from './helpers.js';

coldTest('a first visit builds a world behind the loading overlay, then shows a map that can be read', async ({ page }) => {
  coldTest.setTimeout(240_000);
  const errors = watchForErrors(page);
  await page.goto('/');

  // The overlay is modal while the world is built: it names the stage and nothing behind it responds.
  const overlay = page.getByTestId('loading-overlay');
  await expect(overlay).toHaveAttribute('data-mode', 'generate');
  await expect(overlay.getByRole('list', { name: 'Loading stages' }).getByRole('listitem').first()).toBeVisible();
  await expect(overlay.getByRole('status')).toHaveText(/\S/);
  await expect(overlay.getByRole('progressbar')).toBeVisible();
  await expect(page.getByTestId('studio-content')).toHaveAttribute('inert', '');

  await waitForWorld(page);
  await expect(page.getByTestId('loading-backdrop')).toHaveCount(0);
  await expect(page.getByTestId('regenerate')).toBeEnabled();

  // The map is drawn, in every style.
  await tilesSettled(page);
  expect(await coloursDrawn(page)).toBeGreaterThan(4);
  await page.getByTestId('toggle-style-panel').click();
  for (const style of ['fantasy-parchment', 'hypsometric-relief', 'biomes-climate', 'clean-atlas']) {
    await page.getByTestId(`style-option-${style}`).click();
    await expect(page.getByTestId(`style-option-${style}`)).toHaveAttribute('aria-pressed', 'true');
    await tilesSettled(page);
    expect(await coloursDrawn(page), `${style} is drawn`).toBeGreaterThan(4);
  }

  // Escape in the Layers panel shuts it and puts focus back on its button.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('toggle-style-panel')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId('toggle-style-panel')).toBeFocused();

  // A click on a capital says what it is, without moving the map or covering the scale bar.
  const canvas = page.getByTestId('map-canvas');
  const view = await cameraOf(canvas);
  await canvas.click({ position: await capitalOnScreen(canvas) });
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
  await expect(page.getByTestId('inspector-title')).toHaveText(/\S/);
  await expect(page.getByTestId('inspector-wards').getByRole('button').first()).toBeVisible();
  expect(await cameraOf(canvas)).toEqual(view);
  const card = (await page.getByTestId('feature-inspector').boundingBox())!;
  const scale = (await page.getByTestId('scale-hud').boundingBox())!;
  const apart =
    card.x + card.width <= scale.x || scale.x + scale.width <= card.x || card.y + card.height <= scale.y || scale.y + scale.height <= card.y;
  expect(apart, 'the inspector and the scale bar do not overlap').toBe(true);

  // The Atlas tabs are one Tab stop, moved between with the arrow keys.
  await page.getByTestId('atlas-tab-geography').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('atlas-tab-realms')).toBeFocused();
  await expect(page.getByTestId('atlas-tab-realms')).toHaveAttribute('aria-selected', 'true');

  // Every form control has an id and a name, as browsers ask of them for autofill.
  const unnamed = await page.locator('input, select, textarea').evaluateAll((controls) =>
    controls.filter((c) => !c.id || !c.getAttribute('name')).map((c) => c.outerHTML),
  );
  expect(unnamed).toEqual([]);

  errors.expectNone();
});
