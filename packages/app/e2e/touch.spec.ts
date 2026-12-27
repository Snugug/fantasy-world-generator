// The map on a phone: a tap inspects, a drag pans, two fingers zoom, and the inspector stays on
// the screen and usable with a thumb. The pointer rules are tested without a browser in
// test/map-touch-controls.test.ts; here they run once on real touch events.
import type { CDPSession, Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { cameraOf, capitalOnScreen, openStudio, textOf, tilesSettled, watchForErrors } from './helpers.js';

test.describe.configure({ timeout: 180_000 });
test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });

type Point = { x: number; y: number };
const finger = (p: Point, id = 1) => ({ x: Math.round(p.x), y: Math.round(p.y), radiusX: 12, radiusY: 12, force: 0.5, id });

/**
 * Sends raw touches: a tap that rolls a few pixels as a real finger does, a drag, and a pinch.
 *
 * The drag is a finger that moves for 0.6 s and rests before it lifts. The times are stated to the
 * browser, not waited for. Sent with no times, the moves all land in one instant: the browser reads
 * that as a flick, and for a moment after a flick it takes the next tap as stopping the flick, so
 * a tap on a button straight after was lost about one time in six.
 */
function touchDriver(cdp: CDPSession) {
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: ReturnType<typeof finger>[], timestamp?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp });
  return {
    async tap(p: Point): Promise<void> {
      await send('touchStart', [finger(p)]);
      await send('touchMove', [finger({ x: p.x + 5, y: p.y + 5 })]);
      await send('touchEnd', []);
    },
    async drag(from: Point, dx: number, dy: number): Promise<void> {
      const began = Date.now() / 1000 - 1.2;
      const at = (part: number) => [finger({ x: from.x + dx * part, y: from.y + dy * part })];
      await send('touchStart', at(0), began);
      for (let step = 1; step <= 6; step++) await send('touchMove', at(step / 6), began + step * 0.1);
      for (let rest = 1; rest <= 3; rest++) await send('touchMove', at(1), began + 0.6 + rest * 0.1);
      await send('touchEnd', [], began + 0.95);
    },
    async spread(a: Point, b: Point, by: number): Promise<void> {
      await send('touchStart', [finger(a, 1), finger(b, 2)]);
      await send('touchMove', [finger({ x: a.x - by, y: a.y }, 1), finger({ x: b.x + by, y: b.y }, 2)]);
      await send('touchEnd', []);
    },
  };
}

/** Passes once the inspector is shown wholly inside the screen. */
async function expectInspectorOnScreen(page: Page): Promise<void> {
  const inspector = page.getByTestId('feature-inspector');
  await expect(inspector).toBeVisible();
  await expect(async () => {
    const box = (await inspector.boundingBox())!;
    const screen = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width + 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(screen.height + 0.5);
  }).toPass();
}

/** The close button takes a thumb: every point within 20 px of its middle is the button. */
async function closeButtonTakesAThumb(close: Locator): Promise<void> {
  const allHit = await close.evaluate((btn) => {
    const r = btn.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return [[-20, -20], [20, -20], [-20, 20], [20, 20]].every(([dx, dy]) => {
      const hit = document.elementFromPoint(cx + dx!, cy + dy!);
      return hit === btn || btn.contains(hit);
    });
  });
  expect(allHit).toBe(true);
}

test('on a phone a tap inspects, a drag pans, two fingers zoom, and the inspector stays on screen', async ({ page, context }) => {
  const errors = watchForErrors(page);
  await openStudio(page);
  await tilesSettled(page);
  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const touch = touchDriver(await context.newCDPSession(page));

  // A tap, rolling a little as a finger does, inspects the place and does not move the map.
  const before = await cameraOf(canvas);
  await touch.tap({ x: 195, y: 422 });
  await expectInspectorOnScreen(page);
  expect(await cameraOf(canvas)).toEqual(before);
  const place = await textOf(page.getByTestId('inspector-title'));

  // Dragged off the screen the place takes its inspector with it; dragged back, it returns.
  await touch.drag({ x: 340, y: 200 }, -300, 0);
  await expect(inspector).toBeHidden();
  expect((await cameraOf(canvas)).lon).toBeGreaterThan(before.lon);
  await touch.drag({ x: 40, y: 200 }, 300, 0);
  await expectInspectorOnScreen(page);
  await expect(page.getByTestId('inspector-title')).toHaveText(place);

  const close = page.getByTestId('inspector-close');
  await closeButtonTakesAThumb(close);
  await close.tap();
  await expect(inspector).toBeHidden();

  // Two fingers spreading zoom in, and lifting them inspects nothing.
  await touch.spread({ x: 140, y: 400 }, { x: 250, y: 400 }, 50);
  await expect.poll(async () => (await cameraOf(canvas)).zoom).toBeGreaterThan(before.zoom + 0.2);
  await expect(inspector).toBeHidden();

  // A tap on a capital's marker finds the capital under a finger.
  await canvas.focus();
  await page.keyboard.press('0');
  await expect.poll(async () => (await cameraOf(canvas)).zoom).toBeCloseTo(before.zoom, 2);
  await touch.tap(await capitalOnScreen(canvas));
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
  await close.tap();

  // On the narrowest phones, a place at either edge still has its inspector wholly on screen.
  for (const screen of [{ width: 360, height: 800 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(screen);
    for (const x of [36, screen.width - 36]) {
      await touch.tap({ x, y: 220 });
      await expectInspectorOnScreen(page);
      await close.tap();
      await expect(inspector).toBeHidden();
    }
  }
  errors.expectNone();
});
