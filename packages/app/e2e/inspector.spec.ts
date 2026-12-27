// The inspector: the floating card that says what a place on the map is. One visit covers it:
// reaching and leaving it from the keyboard without losing the place on the map, going from a town
// to its quarters and landmarks, and moving the card out of the way.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { cameraOf, capitalOnScreen, openStudio, textOf } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

const focusedId = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.mapFeatureId ?? null);

/**
 * Owner, 2026-11-25: Tab goes from a map item into its inspector and round inside it, Escape or
 * Space closes it, and focus is then on the same item with the map where it was.
 */
async function reachedAndClosedFromTheKeyboard(page: Page): Promise<void> {
  const canvas = page.getByTestId('map-canvas');
  const shell = page.locator('.map-viewport-shell');
  const inspector = page.getByTestId('feature-inspector');
  const town = page.locator('button[data-map-feature-kind="city"]').first();
  await town.focus();
  await expect(page.getByTestId('inspector-title')).toHaveText(await textOf(town));
  const centred = await cameraOf(canvas);

  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-body')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('inspector-close')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('inspector-drag-handle')).toBeFocused();
  // Shift+Tab from the first stop wraps to the last, still inside the inspector.
  await page.keyboard.press('Shift+Tab');
  expect(await inspector.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await expect(page.getByTestId('inspector-drag-handle')).not.toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-drag-handle')).toBeFocused();
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  expect(await cameraOf(canvas)).toEqual(centred);

  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  await expect(town).toBeFocused();
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Space on an item shows its details again, and hides them, without moving the map.
  await page.keyboard.press('Space');
  await expect(inspector).toBeVisible();
  await page.keyboard.press('Space');
  await expect(inspector).toBeHidden();
  await expect(town).toBeFocused();
  expect(await cameraOf(canvas)).toEqual(centred);
}

/**
 * Owner, 2026-12-01 (#6): the item the inspector shows is the place on the map, however the
 * inspector was opened. Closing it from inside comes back to that item among its neighbours, and
 * Enter on the map while it is shown goes into that item.
 */
async function openedByClickIsThePlaceOnTheMap(page: Page): Promise<string> {
  const canvas = page.getByTestId('map-canvas');
  const shell = page.locator('.map-viewport-shell');
  const inspector = page.getByTestId('feature-inspector');
  await canvas.focus();
  await page.keyboard.press('0');
  await expect(page.getByTestId('map-live-region')).toContainText('Reset map view');
  const capital = await capitalOnScreen(canvas);
  const openByClick = async (): Promise<string> => {
    await canvas.click({ position: capital });
    await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
    await expect(canvas).toBeFocused();
    return textOf(page.getByTestId('inspector-title'));
  };

  for (const close of [() => page.getByTestId('inspector-close').click(), () => page.keyboard.press('Escape')]) {
    const town = await openByClick();
    const view = await cameraOf(canvas);
    await page.keyboard.press('Tab');
    await expect.poll(() => inspector.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await close();
    await expect(inspector).toBeHidden();
    await expect(page.locator('button[data-map-feature-kind="city"]:focus')).toHaveText(town);
    await expect(shell).toHaveAttribute('data-map-layer', 'cities');
    expect(await cameraOf(canvas)).toEqual(view);
  }

  const town = await openByClick();
  const townId = (await page.locator('button[data-map-feature-kind="city"]', { hasText: town }).first().getAttribute('data-map-feature-id'))!;
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'streets');
  const inside = new RegExp(`^(ward|landmark)-${townId.slice('city-'.length)}-`);
  await expect.poll(() => focusedId(page), { timeout: 30_000 }).toMatch(inside);
  return town;
}

/**
 * Owner, 2026-11-25: in a town's inspector every quarter and every institution is a button that
 * zooms straight to it with the inspector open on it; a quarter inspected is outlined on the map.
 */
async function aTownsQuartersAndLandmarksAreOpenedFromIt(page: Page, town: string): Promise<void> {
  const canvas = page.getByTestId('map-canvas');
  const title = page.getByTestId('inspector-title');
  const kind = page.getByTestId('inspector-kind');
  const crumbs = page.getByTestId('inspector-breadcrumbs');
  const backToTown = async (): Promise<void> => {
    await crumbs.getByRole('button', { name: town, exact: true }).click();
    await expect(page.getByTestId('inspector-settlement')).toBeVisible();
  };
  await backToTown();
  // Every one is listed: none folded away behind a "+N more".
  await expect(page.getByTestId('feature-inspector')).not.toContainText(/\d+ more/);

  const ward = page.getByTestId('inspector-wards').getByRole('button').first();
  const wardName = (await textOf(ward)).split(/[,·]/)[0]!.trim();
  await ward.click();
  await expect(title).toHaveText(wardName);
  await expect(kind).toHaveAttribute('data-kind', 'Ward');
  await expect(page.getByTestId('ward-outline')).toBeAttached();
  await expect(page.getByTestId('inspector-settlement')).toHaveCount(0);
  expect((await cameraOf(canvas)).zoom).toBeGreaterThanOrEqual(16.5);

  await backToTown();
  await page.getByTestId('inspector-institutions').getByRole('button').first().click();
  await expect(kind).toHaveAttribute('data-kind', 'Landmark');
  await expect(crumbs).toContainText(town);
  await expect(page.getByTestId('inspector-settlement')).toHaveCount(0);
  await expect(page.getByTestId('ward-outline')).toHaveCount(0);
  expect((await cameraOf(canvas)).zoom).toBeGreaterThanOrEqual(17.5);
}

async function findEmptyInspectorHeaderPoint(head: Locator): Promise<{ x: number; y: number }> {
  const pt = await head.evaluate((headEl) => {
    const handleEl = headEl.querySelector<HTMLElement>('[data-testid="inspector-drag-handle"]');
    const closeEl = headEl.querySelector<HTMLElement>('[data-testid="inspector-close"]');
    if (!handleEl || !closeEl) return null;
    const hr = headEl.getBoundingClientRect();
    const cr = closeEl.getBoundingClientRect();
    for (const c of [
      { x: cr.left - 12, y: hr.top + hr.height * 0.5 },
      { x: cr.left - 36, y: hr.top + hr.height * 0.5 },
      { x: hr.left + 4, y: hr.top + 4 },
      { x: hr.left + hr.width * 0.5, y: hr.top + 3 },
    ]) {
      if (document.elementFromPoint(c.x, c.y) === handleEl) return c;
    }
    return null;
  });
  expect(pt).not.toBeNull();
  return pt!;
}

async function dragFrom(page: Page, from: { x: number; y: number }, dx: number, dy: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}

/** The header is steady under the pointer and the keyboard, and its text can be selected. */
async function theHeaderIsSteadyAndItsTextSelectable(page: Page): Promise<void> {
  const inspector = page.getByTestId('feature-inspector');
  const head = inspector.locator('.inspector-head');
  const title = page.getByTestId('inspector-title');
  const parts = [inspector, title, page.getByTestId('inspector-close'), page.getByTestId('inspector-kind')];
  const rects = () => Promise.all(parts.map((p) => p.boundingBox()));
  const atRest = await rects();
  const empty = await findEmptyInspectorHeaderPoint(head);
  await page.mouse.move(empty.x, empty.y);
  expect(await rects()).toEqual(atRest);
  await page.getByTestId('inspector-close').hover();
  expect(await rects()).toEqual(atRest);
  await page.getByTestId('inspector-close').focus();
  expect(await rects()).toEqual(atRest);

  // Pressing on the title and dragging across it selects its text. The card stays where it is,
  // even though a map item had the focus until the press.
  const text = await title.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const line = range.getClientRects()[0]!;
    return { x: line.left, y: line.top + line.height / 2, width: line.width };
  });
  await dragFrom(page, { x: text.x + 1, y: text.y }, text.width - 2, 0);
  const selected = await page.evaluate(() => window.getSelection()?.toString().trim() ?? '');
  expect(selected).not.toBe('');
  expect(await textOf(title)).toContain(selected);
  expect(await rects()).toEqual(atRest);
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
}

/** Dragged by its header the card follows the pointer, stays on screen, and says where it went. */
async function theCardIsDraggedByItsHeader(page: Page): Promise<void> {
  const inspector = page.getByTestId('feature-inspector');
  const head = inspector.locator('.inspector-head');
  const start = (await inspector.boundingBox())!;
  await dragFrom(page, await findEmptyInspectorHeaderPoint(head), -120, 80);
  await expect(inspector).toHaveAttribute('data-repositioned', 'true');
  const dragged = (await inspector.boundingBox())!;
  expect(dragged.x - start.x).toBeCloseTo(-120, 0);
  expect(dragged.y - start.y).toBeCloseTo(80, 0);
  // A drag is not a click: the move menu stays shut.
  await expect(page.getByTestId('inspector-move-menu')).toBeHidden();

  const screen = page.viewportSize()!;
  await dragFrom(page, await findEmptyInspectorHeaderPoint(head), screen.width, screen.height);
  const clamped = (await inspector.boundingBox())!;
  expect(clamped.x + clamped.width).toBeLessThanOrEqual(screen.width + 1);
  expect(clamped.y + clamped.height).toBeLessThanOrEqual(screen.height + 1);
  const said = await textOf(page.getByTestId('inspector-move-live'));
  expect(said).toContain('Inspector moved to');
  expect(said).not.toMatch(/\d/);

  // Moving the map leaves a card that was put somewhere where it was put.
  await dragFrom(page, { x: 500, y: 400 }, 120, 40);
  expect(await inspector.boundingBox()).toEqual(clamped);
}

/** From the keyboard and the header's menu the card is nudged, docked and put back. */
async function theCardIsMovedFromTheKeyboardAndItsMenu(page: Page): Promise<void> {
  const inspector = page.getByTestId('feature-inspector');
  const head = inspector.locator('.inspector-head');
  const handle = page.getByTestId('inspector-drag-handle');
  const menu = page.getByTestId('inspector-move-menu');
  const live = page.getByTestId('inspector-move-live');
  await handle.focus();
  const before = (await inspector.boundingBox())!;
  await page.keyboard.press('ArrowLeft');
  await expect(live).toContainText('Inspector moved left');
  expect((await inspector.boundingBox())!.x).toBeLessThan(before.x);
  await page.keyboard.press('Home');
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
  await expect(live).toContainText('Inspector position reset');

  const point = await findEmptyInspectorHeaderPoint(head);
  await page.mouse.click(point.x, point.y);
  await expect(menu).toBeVisible();
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(inspector).toBeVisible();
  await expect(handle).toBeFocused();

  await page.mouse.click(point.x, point.y);
  await page.getByTestId('inspector-dock-left').click();
  await expect(menu).toBeHidden();
  await expect(live).toContainText('Inspector docked left');
  const docked = (await inspector.boundingBox())!;

  // Another place inspected is shown in the card where it was put.
  const other = page.locator('button[data-map-feature-kind="city"]').nth(1);
  await other.focus();
  await expect(page.getByTestId('inspector-title')).toHaveText(await textOf(other));
  expect(await inspector.boundingBox()).toEqual(docked);

  await page.mouse.click(docked.x + docked.width / 2, docked.y + 4);
  await page.getByTestId('inspector-reset-pos').click();
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
}

test('the inspector is used from the keyboard, opens a town\'s quarters and landmarks, and is moved out of the way', async ({
  page,
}) => {
  await openStudio(page);
  await test.step('reached and closed from the keyboard', () => reachedAndClosedFromTheKeyboard(page));
  const town = await test.step('opened by click', () => openedByClickIsThePlaceOnTheMap(page));
  await test.step('quarters and landmarks', () => aTownsQuartersAndLandmarksAreOpenedFromIt(page, town));
  await test.step('steady header', () => theHeaderIsSteadyAndItsTextSelectable(page));
  await test.step('dragged', () => theCardIsDraggedByItsHeader(page));
  await test.step('keyboard and menu', () => theCardIsMovedFromTheKeyboardAndItsMenu(page));
});
