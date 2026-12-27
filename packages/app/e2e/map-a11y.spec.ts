// The map for people who do not use a pointer or cannot see it: every country, town, quarter and
// landmark is a real element with a name, reached from the keyboard, found by the browser's
// find-in-page and by the map's own finder. Where the browser can draw HTML inside a canvas the
// elements live in the canvas; elsewhere they sit in an overlay above it. The keyboard rules
// themselves are tested without a browser in test/map-keyboard.test.ts; here they run once for real.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { cameraOf, openStudio, textOf } from './helpers.js';

test.describe.configure({ timeout: 180_000 });

interface NativeHtmlInCanvasTelemetry {
  nativeApisPresent: {
    content: boolean;
    requestPaint: boolean;
    captureElementImage: boolean;
    getElementImageDefaultSize: boolean;
    updateElementGeometry: boolean;
    clearElementGeometry: boolean;
    texElementSubImage2D: boolean;
  };
  requestPaintCalls: number;
  captureCalls: number;
  getDefaultSizeCalls: number;
  texElementSubImage2DCalls: number;
  texElementSubImage2DThrown: number;
  updateGeometryCalls: number;
  clearGeometryCalls: number;
  webglErrors: number[];
}

async function installHtmlInCanvasTelemetry(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const canvasProto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
    const glProto = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
    const telemetry: NativeHtmlInCanvasTelemetry = {
      nativeApisPresent: {
        content: 'content' in HTMLCanvasElement.prototype,
        requestPaint: typeof canvasProto.requestPaint === 'function',
        captureElementImage: typeof canvasProto.captureElementImage === 'function',
        getElementImageDefaultSize: typeof canvasProto.getElementImageDefaultSize === 'function',
        updateElementGeometry: typeof canvasProto.updateElementGeometry === 'function',
        clearElementGeometry: typeof canvasProto.clearElementGeometry === 'function',
        texElementSubImage2D: typeof glProto.texElementSubImage2D === 'function',
      },
      requestPaintCalls: 0,
      captureCalls: 0,
      getDefaultSizeCalls: 0,
      texElementSubImage2DCalls: 0,
      texElementSubImage2DThrown: 0,
      updateGeometryCalls: 0,
      clearGeometryCalls: 0,
      webglErrors: [],
    };
    (window as unknown as Record<string, unknown>).__htmlInCanvasTelemetry = telemetry;
    const wrapCanvas = (name: string, onCall: () => void) => {
      const orig = canvasProto[name];
      if (typeof orig !== 'function') return;
      canvasProto[name] = function (...args: unknown[]) {
        onCall();
        return Reflect.apply(orig as (...a: unknown[]) => unknown, this, args);
      };
    };
    wrapCanvas('requestPaint', () => telemetry.requestPaintCalls++);
    wrapCanvas('captureElementImage', () => telemetry.captureCalls++);
    wrapCanvas('getElementImageDefaultSize', () => telemetry.getDefaultSizeCalls++);
    wrapCanvas('updateElementGeometry', () => telemetry.updateGeometryCalls++);
    wrapCanvas('clearElementGeometry', () => telemetry.clearGeometryCalls++);
  });
  await page.addInitScript(() => {
    const glProto = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
    const origTexSub = glProto.texElementSubImage2D;
    if (typeof origTexSub !== 'function') return;
    glProto.texElementSubImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
      const telemetry = (window as unknown as Record<string, NativeHtmlInCanvasTelemetry>).__htmlInCanvasTelemetry!;
      telemetry.texElementSubImage2DCalls++;
      try {
        return Reflect.apply(origTexSub as (...a: unknown[]) => unknown, this, args);
      } catch (err) {
        telemetry.texElementSubImage2DThrown++;
        throw err;
      } finally {
        const glErr = this.getError();
        if (glErr !== 0) telemetry.webglErrors.push(glErr);
      }
    };
  });
}

const cities = (nav: Locator) => nav.locator('button[data-map-feature-kind="city"]');
const focusedFeature = (page: Page, attr: 'id' | 'kind') =>
  page.evaluate((a) => document.activeElement?.getAttribute(`data-map-feature-${a}`) ?? null, attr);

/** Focusing a town shows it: the inspector, the spoken announcement and the badge on the map all name it. */
async function focusingATownShowsIt(page: Page, town: Locator): Promise<string> {
  const name = await textOf(town);
  await town.focus();
  await expect(page.getByTestId('inspector-title')).toHaveText(name);
  await expect(page.getByTestId('map-live-region')).toContainText(name);
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', name);
  return name;
}

/** The map's own finder: `/` or Ctrl+F opens it, typing previews, Escape puts everything back. */
async function theFinderPreviewsAndCancels(page: Page, canvas: Locator, townName: string): Promise<void> {
  const finder = page.getByTestId('map-location-finder');
  const input = page.getByTestId('map-location-search');
  const badge = page.getByTestId('map-focus-badge');
  await expect(finder).toBeHidden();

  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('/');
  await expect(finder).toBeVisible();
  expect(await finder.evaluate((el) => el.matches('dialog:modal'))).toBe(true);
  await expect(input).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(finder).toBeHidden();
  await expect(canvas).toBeFocused();
  await expect(badge).toHaveCount(0);

  const before = await cameraOf(canvas);
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  await page.keyboard.type(townName);
  await expect(badge).toHaveAttribute('data-feature-name', townName);
  // Ctrl+F again stays in the finder and selects what was typed, ready to be typed over.
  await page.keyboard.press('Control+f');
  await expect(input).toBeFocused();
  expect(await input.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0))).toBe(townName);
  await page.keyboard.press('Escape');
  await expect(finder).toBeHidden();
  await expect(badge).toHaveCount(0);
  const after = await cameraOf(canvas);
  expect(after.lon).toBeCloseTo(before.lon, 2);
  expect(after.lat).toBeCloseTo(before.lat, 2);
}

/** Into the map a level at a time with Enter, and back out with Escape, ending on the map. */
async function inAndOutByLevels(page: Page, canvas: Locator): Promise<void> {
  const shell = page.locator('.map-viewport-shell');
  const inspector = page.getByTestId('feature-inspector');
  await canvas.focus();
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  // The map is one stop in the page's tab order.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('toggle-generator-panel')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(canvas).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  expect(await focusedFeature(page, 'kind')).toBe('realm');
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  const town = (await focusedFeature(page, 'id'))!;
  expect(town).toMatch(/^city-/);
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'streets');
  // Focus lands on a quarter or landmark of that town once its items are on the page.
  const inside = new RegExp(`^(ward|landmark)-${town.slice('city-'.length)}-`);
  await expect.poll(() => focusedFeature(page, 'id'), { timeout: 30_000 }).toMatch(inside);
  await expect(inspector).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  expect(await focusedFeature(page, 'id')).toBe(town);
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  expect(await focusedFeature(page, 'kind')).toBe('realm');
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await expect(canvas).toBeFocused();
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);
}

/** Choosing a town in the finder goes to it, among the towns. */
async function theFinderGoesToATown(page: Page, townName: string): Promise<void> {
  await page.keyboard.press('/');
  await expect(page.getByTestId('map-location-search')).toBeFocused();
  await page.keyboard.type(townName);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('map-location-finder')).toBeHidden();
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', townName);
  await expect(page.locator('.map-viewport-shell')).toHaveAttribute('data-map-layer', 'cities');
  await expect(page.getByTestId('inspector-title')).toHaveText(townName);
}

/** The browser's own find-in-page reaching a town's name puts focus on that town. */
async function findInPageReaches(page: Page, town: Locator): Promise<void> {
  const name = await textOf(town);
  const found = await page.evaluate((query) => {
    window.getSelection()?.removeAllRanges();
    return (window as unknown as { find: (q: string) => boolean }).find(query);
  }, name);
  expect(found).toBe(true);
  await expect(town).toBeFocused();
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', name);
}

const telemetryOf = (page: Page) =>
  page.evaluate(() => (window as unknown as Record<string, NativeHtmlInCanvasTelemetry>).__htmlInCanvasTelemetry!);

test('where the browser draws HTML in a canvas, the map items live in the canvas and are drawn by it', async ({ page }) => {
  const pageErrors: string[] = [];
  const overlayWarnings: string[] = [];
  const fallbackRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().includes('HtmlOverlayPass')) overlayWarnings.push(msg.text());
  });
  page.on('request', (req) => {
    if (req.url().includes('MapA11yFallbackOverlay')) fallbackRequests.push(req.url());
  });
  await installHtmlInCanvasTelemetry(page);
  await openStudio(page);

  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('content', 'drawable');
  const nav = canvas.locator('> [data-testid="map-a11y-nav"]');
  await expect(nav).toHaveCount(1);
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toHaveCount(0);

  await focusingATownShowsIt(page, cities(nav).first());
  const moved = await cameraOf(canvas);
  const second = await focusingATownShowsIt(page, cities(nav).nth(1));
  const after = await cameraOf(canvas);
  expect(Math.hypot(after.lon - moved.lon, after.lat - moved.lat)).toBeGreaterThan(0.05);
  await findInPageReaches(page, cities(nav).nth(2));
  await theFinderPreviewsAndCancels(page, canvas, second);
  await inAndOutByLevels(page, canvas);
  await theFinderGoesToATown(page, second);

  // The focused item was drawn into the map by the browser's own calls, with no error from them.
  const t = await telemetryOf(page);
  expect(Object.values(t.nativeApisPresent)).not.toContain(false);
  expect(t.requestPaintCalls).toBeGreaterThan(0);
  expect(t.texElementSubImage2DCalls).toBeGreaterThan(0);
  expect(t.updateGeometryCalls).toBeGreaterThan(0);
  expect(t.texElementSubImage2DThrown).toBe(0);
  expect(t.webglErrors).toEqual([]);
  expect(overlayWarnings).toEqual([]);
  expect(fallbackRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('where the browser cannot, the map items sit in an overlay above the map and work the same', async ({ page }) => {
  const pageErrors: string[] = [];
  const fallbackRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('MapA11yFallbackOverlay')) fallbackRequests.push(req.url());
  });
  // As in Firefox and Safari today: the canvas has no `content` property.
  await page.addInitScript(() => {
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).content;
  });
  await openStudio(page);

  const canvas = page.getByTestId('map-canvas');
  const nav = page.getByTestId('map-a11y-fallback-overlay').getByTestId('map-a11y-nav');
  await expect(nav).toBeAttached();
  await expect(canvas).not.toHaveAttribute('content', 'drawable');
  expect(fallbackRequests.length).toBeGreaterThan(0);

  const first = await focusingATownShowsIt(page, cities(nav).first());
  // The town is put where the Atlas panel does not cover it.
  const atlas = (await page.getByRole('region', { name: 'Atlas' }).boundingBox())!;
  const badge = (await page.getByTestId('map-focus-badge').boundingBox())!;
  expect(badge.x).toBeGreaterThan(atlas.x + atlas.width);

  await findInPageReaches(page, cities(nav).nth(2));
  await theFinderPreviewsAndCancels(page, canvas, first);
  await inAndOutByLevels(page, canvas);
  await theFinderGoesToATown(page, first);
  expect(pageErrors).toEqual([]);
});
