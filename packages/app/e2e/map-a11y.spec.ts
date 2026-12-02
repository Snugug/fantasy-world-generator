import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures.js';
import { waitForWorld } from './helpers.js';

test.describe.configure({ timeout: 300_000 });

const WORLD_TIMEOUT = 210_000;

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

async function getCameraCenter(canvas: Locator): Promise<{ lon: number; lat: number }> {
  return {
    lon: Number(await canvas.getAttribute('data-center-lon')),
    lat: Number(await canvas.getAttribute('data-center-lat')),
  };
}

async function simulateFindInPageSelection(featureBtn: Locator): Promise<void> {
  await featureBtn.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

async function verifyNoExtraChromeAndNativeDialogSearch(page: Page, canvas: Locator): Promise<void> {
  await expect(page.getByTestId('map-skip-link')).toHaveCount(0);
  await expect(page.getByTestId('map-nav-hud')).toHaveCount(0);

  // Native <dialog closedby="any"> exists closed at rest (zero visual chrome)
  const finder = page.getByTestId('map-location-finder');
  await expect(finder).toHaveCount(1);
  await expect(finder).not.toBeVisible();
  const dialogMeta = await finder.evaluate((el) => ({
    tag: el.tagName,
    closedby: el.getAttribute('closedby'),
    roleAttr: el.getAttribute('role'),
    ariaModal: el.getAttribute('aria-modal'),
  }));
  expect(dialogMeta).toEqual({
    tag: 'DIALOG',
    closedby: 'any',
    roleAttr: null,
    ariaModal: null,
  });

  // Pressing '/' from BODY opens native modal <dialog> globally and focuses search input
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
  await page.keyboard.press('/');
  await expect(finder).toBeVisible();
  const isModalOpen = await finder.evaluate((el) => el.matches(':modal'));
  expect(isModalOpen).toBe(true);
  const finderInput = page.getByTestId('map-location-search');
  await expect(finderInput).toBeFocused();
  await expect(finderInput).toHaveAttribute('id', 'map-location-search');
  await expect(finderInput).toHaveAttribute('name', 'mapLocationSearch');
  await expect(page.getByTestId('map-location-section')).toContainText('Realms');
  const defaultKinds = await page
    .locator('#map-location-listbox [role="option"] .option-kind')
    .allTextContents();
  expect(defaultKinds.length).toBeGreaterThan(0);
  expect(defaultKinds.every((k) => k.trim().toLowerCase() === 'realm')).toBe(true);

  // Escape closes native modal <dialog> cleanly and restores focus to <canvas> without leaving a stale badge
  await page.keyboard.press('Escape');
  await expect(finder).not.toBeVisible();
  await expect(canvas).toBeFocused();
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);

  // Ctrl+F takes over once the world is loaded, live-previews on type, and restores camera + clears badge on Escape
  const preSearchCenter = await getCameraCenter(canvas);
  await page.keyboard.press('Control+f');
  await expect(finder).toBeVisible();
  await expect(finderInput).toBeFocused();
  await page.keyboard.type('Tirilmar');
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', 'Tirilmar');
  // Repeat Ctrl+F while open keeps focus in the search input and selects the query text
  await page.keyboard.press('Control+f');
  await expect(finderInput).toBeFocused();
  const selectedQuery = await finderInput.evaluate((el) => {
    const inp = el as HTMLInputElement;
    return inp.value.slice(inp.selectionStart ?? 0, inp.selectionEnd ?? 0);
  });
  expect(selectedQuery).toBe('Tirilmar');
  await page.keyboard.press('Escape');
  await expect(finder).not.toBeVisible();
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);
  const afterCancelCenter = await getCameraCenter(canvas);
  expect(afterCancelCenter.lon).toBeCloseTo(preSearchCenter.lon, 2);
  expect(afterCancelCenter.lat).toBeCloseTo(preSearchCenter.lat, 2);
}

async function verifyLayeredMapNavigation(
  page: Page,
  canvas: Locator,
  nav: Locator,
  searchCityName: string,
): Promise<void> {
  const shell = page.locator('.map-viewport-shell');

  // Layer 0: Page Tab order has ONLY 1 stop for the map (<canvas>) -> straight to Atlas.
  // (With nothing inspected: an open inspector popup is a stop of its own, after the map.)
  const inspectorClose = page.getByTestId('inspector-close');
  if (await inspectorClose.isVisible()) await inspectorClose.click();
  await canvas.focus();
  await expect(canvas).toBeFocused();
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);

  await page.keyboard.press('Tab');
  await expect(page.getByTestId('toggle-generator-panel')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(canvas).toBeFocused();

  // Layer 0 canvas pan & zoom
  const zoomBefore = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('+');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThan(zoomBefore);

  const lonBeforePan = Number(await canvas.getAttribute('data-center-lon'));
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => Math.abs(Number(await canvas.getAttribute('data-center-lon')) - lonBeforePan), {
      timeout: 10_000,
    })
    .toBeGreaterThan(1e-4);
  await expect(page.getByTestId('map-live-region')).toContainText('Panned map east');

  await page.keyboard.press('0');
  await expect(page.getByTestId('map-live-region')).toContainText('Reset map view');

  // Enter from Layer 0 (<canvas>) enters Layer 1 (Realms) with map focus outline kept active
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await expect(shell).toHaveClass(/is-layer-active/);

  const realm1Id = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  const realm1Kind = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-kind') ?? null,
  );
  expect(realm1Id).toMatch(/^realm-/);
  expect(realm1Kind).toBe('realm');

  // Inside Layer 1 (Realms): Arrow keys cycle ONLY through realms (scoped inside Layer 1)
  await page.keyboard.press('ArrowRight');
  const realm2Id = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  const realm2Kind = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-kind') ?? null,
  );
  expect(realm2Id).toBeTruthy();
  expect(realm2Id).not.toBe(realm1Id);
  expect(realm2Kind).toBe('realm');

  await page.keyboard.press('ArrowLeft');
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-map-feature-id') ?? null),
  ).toBe(realm1Id);

  // Enter on Realm 1 frames it and drills into Layer 2 (Cities of Realm 1)
  const worldZoom = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  const firstCityId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  const firstCityKind = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-kind') ?? null,
  );
  expect(firstCityId).toMatch(/^city-/);
  expect(firstCityKind).toBe('city');

  // Inside Layer 2 (Cities): Arrow keys cycle ONLY within this realm's cities
  await page.keyboard.press('ArrowRight');
  const secondCityInRealmId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  expect(secondCityInRealmId).toMatch(/^city-/);
  expect(secondCityInRealmId).not.toBe(firstCityId);

  await page.keyboard.press('ArrowLeft');
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-map-feature-id') ?? null),
  ).toBe(firstCityId);

  // +/- zoom keys still work inside Layer 2 without leaving the focused city
  const cityButton = nav.locator(`[data-map-feature-id="${firstCityId}"]`);
  const realmZoomBeforePlus = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('=');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThan(realmZoomBeforePlus);
  await page.keyboard.press('-');
  await expect(cityButton).toBeFocused();

  // Enter on City drills into Layer 3 (Street-level Wards & Landmarks scoped inside THIS city)
  const settlementId = firstCityId!.replace(/^city-/, '');
  const preCityZoom = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'streets');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(14.5);

  const streetButtons = nav.locator(
    'button[data-map-feature-kind="ward"], button[data-map-feature-kind="landmark"]',
  );
  await expect
    .poll(async () => await streetButtons.count(), { timeout: 15_000 })
    .toBeGreaterThan(0);

  await expect
    .poll(
      async () =>
        await page.evaluate((sid) => {
          const id = document.activeElement?.getAttribute('data-map-feature-id') ?? '';
          const kind = document.activeElement?.getAttribute('data-map-feature-kind') ?? '';
          return (
            (kind === 'ward' || kind === 'landmark') &&
            (id.startsWith(`ward-${sid}-`) || id.startsWith(`landmark-${sid}-`))
          );
        }, settlementId),
      { timeout: 10_000 },
    )
    .toBe(true);

  const firstStreetId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? '',
  );

  // Arrow keys inside Layer 3 stay strictly scoped inside THIS city's wards/landmarks!
  if ((await streetButtons.count()) > 1) {
    await page.keyboard.press('ArrowRight');
    const secondStreetId = await page.evaluate(
      () => document.activeElement?.getAttribute('data-map-feature-id') ?? '',
    );
    expect(secondStreetId).not.toBe(firstStreetId);
    expect(
      secondStreetId.startsWith(`ward-${settlementId}-`) ||
        secondStreetId.startsWith(`landmark-${settlementId}-`),
    ).toBe(true);

    await page.keyboard.press('ArrowLeft');
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute('data-map-feature-id') ?? ''),
    ).toBe(firstStreetId);
  }

  // Tab NEVER traps focus: pressing Tab while zoomed into a city exits straight to Atlas without losing city zoom.
  // (With the item's popup open, Tab goes into the popup first (owner, 2026-11-25): it is closed here.)
  await expect(page.getByTestId('feature-inspector')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feature-inspector')).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('toggle-generator-panel')).toBeFocused();
  expect(Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThanOrEqual(14.5);

  // Shift+Tab returns to <canvas> and Enter resumes directly inside this city's street layer
  await page.keyboard.press('Shift+Tab');
  await expect(canvas).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'streets');

  // An item's popup, where one has opened, takes the first Escape for itself (owner, 2026-11-25).
  await page.waitForTimeout(600);
  if (await page.getByTestId('feature-inspector').isVisible()) {
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('feature-inspector')).toBeHidden();
  }

  // Escape #1: Layer 3 (Wards) -> Layer 2 (Parent City) restoring pre-city zoom
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeCloseTo(preCityZoom, 1);
  await expect(cityButton).toBeFocused();

  // Escape #2: Layer 2 (City) -> Layer 1 (Parent Realm) restoring world zoom
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeCloseTo(worldZoom, 1);
  expect(
    await page.evaluate(() => document.activeElement?.getAttribute('data-map-feature-id') ?? null),
  ).toBe(realm1Id);

  // Escape #3: Layer 1 (Realms) -> Layer 0 (Map Canvas), hiding focus badge
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await expect(canvas).toBeFocused();
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);

  // '/' native <dialog> search jumps directly to a city and enters its layer
  await page.keyboard.press('/');
  const finder = page.getByTestId('map-location-finder');
  await expect(finder).toBeVisible();
  await page.keyboard.type(searchCityName);
  await page.keyboard.press('Enter');
  await expect(finder).not.toBeVisible();
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', searchCityName);
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // The city found is inspected; the first Escape closes its popup and nothing else (owner, 2026-11-25).
  await expect(page.getByTestId('feature-inspector')).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feature-inspector')).toBeHidden();
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Escape steps up from searched city -> parent realm -> canvas cleanly. The realm stepped back to
  // is inspected in its turn, so its popup takes the next Escape (closed even while still opening).
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feature-inspector')).toBeHidden();
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await expect(canvas).toBeFocused();
  await expect(page.getByTestId('map-focus-badge')).toHaveCount(0);
}

test('native HTML-in-Canvas mode (Chromium 158): mounts inside <canvas content="drawable">, never loads fallback overlay, and drives real requestPaint + texElementSubImage2D + updateElementGeometry', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const overlayWarnings: string[] = [];
  const fallbackChunkRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'warning' && msg.text().includes('HtmlOverlayPass')) {
      overlayWarnings.push(msg.text());
    }
  });
  page.on('request', (req) => {
    if (req.url().includes('MapA11yFallbackOverlay')) {
      fallbackChunkRequests.push(req.url());
    }
  });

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

    const wrapCanvasMethod = (name: string, onCall: () => void) => {
      const orig = canvasProto[name];
      if (typeof orig !== 'function') return;
      canvasProto[name] = function (...args: unknown[]) {
        onCall();
        return Reflect.apply(orig as (...a: unknown[]) => unknown, this, args);
      };
    };

    wrapCanvasMethod('requestPaint', () => {
      telemetry.requestPaintCalls++;
    });
    wrapCanvasMethod('captureElementImage', () => {
      telemetry.captureCalls++;
    });
    wrapCanvasMethod('getElementImageDefaultSize', () => {
      telemetry.getDefaultSizeCalls++;
    });
    wrapCanvasMethod('updateElementGeometry', () => {
      telemetry.updateGeometryCalls++;
    });
    wrapCanvasMethod('clearElementGeometry', () => {
      telemetry.clearGeometryCalls++;
    });

    const origTexSub = glProto.texElementSubImage2D;
    if (typeof origTexSub === 'function') {
      glProto.texElementSubImage2D = function (this: WebGL2RenderingContext, ...args: unknown[]) {
        telemetry.texElementSubImage2DCalls++;
        try {
          return Reflect.apply(
            origTexSub as (...a: unknown[]) => unknown,
            this,
            args,
          );
        } catch (err) {
          telemetry.texElementSubImage2DThrown++;
          throw err;
        } finally {
          const glErr = this.getError();
          if (glErr !== 0) {
            telemetry.webglErrors.push(glErr);
          }
        }
      };
    }
  });

  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const canvas = page.getByTestId('map-canvas');
  await expect(canvas).toHaveAttribute('content', 'drawable');

  // Fallback overlay must NEVER be mounted or requested in native HTML-in-Canvas mode
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toHaveCount(0);
  expect(fallbackChunkRequests).toEqual([]);

  // Semantic nav is mounted directly inside <canvas>
  const navInsideCanvas = canvas.locator('> [data-testid="map-a11y-nav"]');
  await expect(navInsideCanvas).toHaveCount(1);

  const cityButtons = navInsideCanvas.locator('button[data-map-feature-kind="city"]');
  expect(await cityButtons.count()).toBeGreaterThan(2);

  // Focusing the first city inside <canvas> centers it, updates inspector + live region, and drives real HTML-in-Canvas upload + geometry
  const firstCity = cityButtons.first();
  const firstCityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  await expect(page.getByTestId('inspector-title')).toContainText(firstCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(firstCityName);
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', firstCityName);

  await expect
    .poll(
      async () => {
        return await page.evaluate(() => {
          const t = (window as unknown as Record<string, NativeHtmlInCanvasTelemetry>)
            .__htmlInCanvasTelemetry;
          return t
            ? {
                requestPaint: t.requestPaintCalls > 0,
                dimsQueried: t.captureCalls > 0 || t.getDefaultSizeCalls > 0,
                texSub: t.texElementSubImage2DCalls > 0,
                geo: t.updateGeometryCalls > 0,
              }
            : null;
        });
      },
      { timeout: 15_000 },
    )
    .toEqual({
      requestPaint: true,
      dimsQueried: true,
      texSub: true,
      geo: true,
    });

  // Focusing a second city moves the camera away from the first city
  const centerAfterFirst = await getCameraCenter(canvas);
  const secondCity = cityButtons.nth(1);
  const secondCityName = ((await secondCity.textContent()) ?? '').trim();
  await secondCity.focus();
  await expect(page.getByTestId('inspector-title')).toContainText(secondCityName, {
    timeout: 10_000,
  });
  const centerAfterSecond = await getCameraCenter(canvas);
  expect(
    Math.hypot(centerAfterSecond.lon - centerAfterFirst.lon, centerAfterSecond.lat - centerAfterFirst.lat),
  ).toBeGreaterThan(0.05);

  // Real window.find() in native HTML-in-Canvas mode selects inside .map-a11y-btn and moves focus to the matched city
  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  const thirdCityId = await thirdCity.getAttribute('data-map-feature-id');
  const findResult = await page.evaluate((query) => {
    const sel = window.getSelection();
    sel?.removeAllRanges();
    const ok = (window as unknown as { find: (q: string) => boolean }).find(query);
    const node = sel?.anchorNode;
    const el = node instanceof Element ? node : node?.parentElement ?? null;
    const matchedBtn = el?.closest?.('[data-map-feature-id]') as HTMLElement | null;
    return {
      ok,
      selectedText: sel?.toString() ?? '',
      matchedId: matchedBtn?.getAttribute('data-map-feature-id') ?? null,
    };
  }, thirdCityName);
  expect(findResult.ok).toBe(true);
  expect(findResult.selectedText.toLowerCase()).toContain(thirdCityName.toLowerCase());
  expect(findResult.matchedId).toBe(thirdCityId);
  await expect(thirdCity).toBeFocused();

  await verifyNoExtraChromeAndNativeDialogSearch(page, canvas);
  await verifyLayeredMapNavigation(page, canvas, navInsideCanvas, secondCityName);

  // Verify heading hierarchy and Style & Overlays Escape dismissal
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('heading', { level: 2, name: 'Style & Overlays' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Atlas' }).getByRole('heading', { level: 2 })).toBeVisible();
  await expect(page.locator('aside[data-testid="feature-inspector"] h2')).toHaveCount(1);
  await page.getByTestId('style-option-clean-atlas').focus();
  await page.keyboard.press('Escape');
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(toggleStyleBtn).toBeFocused();

  const telemetry = await page.evaluate(
    () =>
      (window as unknown as Record<string, NativeHtmlInCanvasTelemetry>).__htmlInCanvasTelemetry!,
  );
  expect(telemetry.nativeApisPresent).toEqual({
    content: true,
    requestPaint: true,
    captureElementImage: true,
    getElementImageDefaultSize: true,
    updateElementGeometry: true,
    clearElementGeometry: true,
    texElementSubImage2D: true,
  });
  expect(telemetry.requestPaintCalls).toBeGreaterThan(0);
  expect(telemetry.getDefaultSizeCalls).toBeGreaterThan(0);
  expect(telemetry.texElementSubImage2DCalls).toBeGreaterThan(0);
  expect(telemetry.texElementSubImage2DThrown).toBe(0);
  expect(telemetry.updateGeometryCalls).toBeGreaterThan(0);
  expect(telemetry.webglErrors).toEqual([]);
  expect(overlayWarnings).toEqual([]);
  expect(fallbackChunkRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('fallback mode (Firefox/Safari without HTML-in-Canvas): loads fallback overlay, centers in unobstructed viewport, supports Find-in-Page, native dialog search, and layered keyboard navigation', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const fallbackChunkRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('request', (req) => {
    if (req.url().includes('MapA11yFallbackOverlay')) {
      fallbackChunkRequests.push(req.url());
    }
  });

  await page.addInitScript(() => {
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).content;
  });

  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const hasContentApi = await page.evaluate(() => 'content' in HTMLCanvasElement.prototype);
  expect(hasContentApi).toBe(false);

  const canvas = page.getByTestId('map-canvas');
  const nav = page.getByTestId('map-a11y-nav');

  expect(fallbackChunkRequests.length).toBeGreaterThan(0);
  await expect(canvas).not.toHaveAttribute('content', 'drawable');
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toBeAttached();
  await expect(nav).toBeAttached();

  // Fallback map buttons use opacity: 1 (so native Ctrl+F highlights are visible) and are positioned over the map
  const fallbackBtnStyle = await nav.locator('button[data-map-feature-kind="city"]').first().evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { opacity: cs.opacity, x: r.x, y: r.y };
  });
  expect(fallbackBtnStyle.opacity).toBe('1');
  expect(fallbackBtnStyle.x).toBeGreaterThan(200);
  expect(fallbackBtnStyle.y).toBeGreaterThan(50);

  const cityButtons = nav.locator('button[data-map-feature-kind="city"]');
  expect(await cityButtons.count()).toBeGreaterThan(2);

  // Focusing the first city centers it in the unobstructed viewport
  const firstCity = cityButtons.first();
  const firstCityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  const focusBadge = page.getByTestId('map-focus-badge');
  await expect(focusBadge).toBeVisible();
  await expect(focusBadge).toHaveAttribute('data-feature-name', firstCityName);
  await expect(page.getByTestId('inspector-title')).toContainText(firstCityName, {
    timeout: 10_000,
  });

  const atlasPanel = page.getByRole('region', { name: 'Atlas' });
  const atlasBox = await atlasPanel.boundingBox();
  const canvasBox = await canvas.boundingBox();
  const badgeBox = await focusBadge.boundingBox();
  expect(atlasBox).not.toBeNull();
  expect(canvasBox).not.toBeNull();
  expect(badgeBox).not.toBeNull();
  if (atlasBox && canvasBox && badgeBox) {
    const atlasRight = atlasBox.x + atlasBox.width;
    const badgeCenterX = badgeBox.x + badgeBox.width * 0.5;
    expect(badgeBox.x).toBeGreaterThan(atlasRight);
    const expectedUnobstructedCenterX = 380 + (canvasBox.width - 380 - 28) * 0.5;
    expect(Math.abs(badgeCenterX - expectedUnobstructedCenterX)).toBeLessThan(30);
    expect(badgeCenterX).toBeGreaterThan(canvasBox.x + canvasBox.width * 0.5);
  }

  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  await simulateFindInPageSelection(thirdCity);
  await expect(thirdCity).toBeFocused();
  await expect(focusBadge).toHaveAttribute('data-feature-name', thirdCityName);

  await verifyNoExtraChromeAndNativeDialogSearch(page, canvas);

  // Verify layered keyboard navigation in fallback mode (full street-layer drill-down is covered in the native test)
  const shell = page.locator('.map-viewport-shell');
  const inspectorClose = page.getByTestId('inspector-close');
  if (await inspectorClose.isVisible()) await inspectorClose.click();
  await canvas.focus();
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feature-inspector')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'realms');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('feature-inspector')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(shell).toHaveAttribute('data-map-layer', 'canvas');
  await expect(canvas).toBeFocused();

  expect(pageErrors).toEqual([]);
});

// Owner, 2026-11-25: the inspector popup must be usable from the keyboard without losing the place
// on the map: Tab goes into it, Shift+Tab and Escape come back to the same item, and Escape on the
// item closes the popup and nothing else.
test('the inspector popup is reached and closed from the keyboard without losing the place on the map', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const canvas = page.getByTestId('map-canvas');
  const shell = page.locator('.map-viewport-shell');
  const inspector = page.getByTestId('feature-inspector');
  const city = page.locator('button[data-map-feature-kind="city"]').first();
  const cityName = ((await city.textContent()) ?? '').trim();

  await city.focus();
  await expect(page.getByTestId('inspector-title')).toContainText(cityName, { timeout: 10_000 });
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');
  const centred = await getCameraCenter(canvas);

  // Into the popup, up to its header controls via Shift+Tab, wrapping within it, and back via Escape.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-body')).toBeFocused();
  // On through the popup: breadcrumbs first when present (else wards), keeping map layer intact.
  await page.keyboard.press('Tab');
  const firstCrumb = page.getByTestId('inspector-breadcrumbs').getByRole('button').first();
  if ((await firstCrumb.count()) > 0) {
    await expect(firstCrumb).toBeFocused();
  } else {
    await expect(page.getByTestId('inspector-wards').getByRole('button').first()).toBeFocused();
  }
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Shift+Tab from the body steps directly up to Close then Move without tabbing through the whole card.
  await page.getByTestId('inspector-body').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('inspector-close')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('inspector-drag-handle')).toBeFocused();
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Shift+Tab from Move wraps to the last focusable item inside the inspector (never tabs out).
  await page.keyboard.press('Shift+Tab');
  const wrappedInsideInspector = await inspector.evaluate((el) => {
    const active = document.activeElement;
    return Boolean(active && el.contains(active) && active !== el.querySelector('[data-testid="inspector-drag-handle"]'));
  });
  expect(wrappedInsideInspector).toBe(true);
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Tab from that last focusable item wraps back around to Move -> Close -> body.
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-drag-handle')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-close')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('inspector-body')).toBeFocused();
  await expect(inspector).toBeVisible();
  expect(await getCameraCenter(canvas)).toEqual(centred);

  // Escape inside the popup closes it and comes back to the item.
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  await expect(city).toBeFocused();
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Escape on an item closes the popup only: focus and the layer stay, and the arrows carry on from there.
  await page.keyboard.press('ArrowRight');
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  const next = page.locator('button[data-map-feature-kind="city"]:focus');
  const nextId = await next.getAttribute('data-map-feature-id');
  expect(nextId).not.toBe(await city.getAttribute('data-map-feature-id'));
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.mapFeatureId)).toBe(nextId);
  await expect(shell).toHaveAttribute('data-map-layer', 'cities');

  // Space brings the popup back on the same item, and hides it again, without going into the city.
  const zoom = await canvas.getAttribute('data-zoom');
  await page.keyboard.press('Space');
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('inspector-title')).toHaveText(((await next.textContent()) ?? '').trim());
  await page.keyboard.press('Space');
  await expect(inspector).toBeHidden();
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.mapFeatureId)).toBe(nextId);
  expect(await canvas.getAttribute('data-zoom')).toBe(zoom);

  // The item's name pill carries the name alone: what it is and where is in the popup.
  await expect(page.getByTestId('map-focus-badge')).toHaveAttribute('data-feature-name', ((await next.textContent()) ?? '').trim());
});

// Owner, 2026-12-01 (#6): the item the inspector shows is the place on the map, however the
// inspector was opened. Closing it from inside comes back to that item at its own depth, and Enter
// on the map while it is shown goes into that item, not the first realm.
test('an item opened by click is where focus returns on close, and where Enter on the map goes', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const canvas = page.getByTestId('map-canvas');
  const shell = page.locator('.map-viewport-shell');
  const inspector = page.getByTestId('feature-inspector');
  const title = page.getByTestId('inspector-title');
  await expect(canvas).toHaveAttribute('data-capital-screen-x', /.+/);
  const capX = Number(await canvas.getAttribute('data-capital-screen-x'));
  const capY = Number(await canvas.getAttribute('data-capital-screen-y'));

  const openCapitalByClick = async (): Promise<string> => {
    await canvas.click({ position: { x: capX, y: capY } });
    await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital', { timeout: 10_000 });
    await expect(canvas).toBeFocused();
    return ((await title.textContent()) ?? '').trim();
  };

  // Closed from inside, with the close button or Escape: focus is on the town, among the towns.
  for (const closeWith of ['button', 'Escape'] as const) {
    const town = await openCapitalByClick();
    const centred = await getCameraCenter(canvas);
    await page.keyboard.press('Tab');
    expect(await inspector.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    if (closeWith === 'button') await page.getByTestId('inspector-close').click();
    else await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
    const focused = page.locator('button[data-map-feature-kind="city"]:focus');
    await expect(focused).toHaveText(town);
    await expect(shell).toHaveAttribute('data-map-layer', 'cities');
    await expect(inspector).toBeHidden();
    expect(await getCameraCenter(canvas)).toEqual(centred);
  }

  // Enter on the map with the town inspected goes into that town.
  const town = await openCapitalByClick();
  const settlementId = await page
    .locator('button[data-map-feature-kind="city"]', { hasText: town })
    .first()
    .getAttribute('data-map-feature-id');
  await page.keyboard.press('Enter');
  await expect(shell).toHaveAttribute('data-map-layer', 'streets', { timeout: 15_000 });
  const inside = page.locator('button[data-map-feature-id]:focus');
  await expect(inside).toHaveAttribute('data-map-feature-id', new RegExp(`^(ward|landmark)-${settlementId!.replace('city-', '')}-`));
});

// Owner, 2026-11-25: in a town's inspector every ward and every institution is a button that zooms
// straight to it with the inspector open on it; a ward inspected is outlined on the map, and a
// landmark's inspector says which ward it is in.
test('a ward or institution button in the inspector zooms to it, with the inspector open on it', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const title = page.getByTestId('inspector-title');
  const summary = page.getByTestId('world-summary');
  await expect(canvas).toHaveAttribute('data-capital-screen-x', /.+/);

  // The capital, by its marker.
  const capX = Number(await canvas.getAttribute('data-capital-screen-x'));
  const capY = Number(await canvas.getAttribute('data-capital-screen-y'));
  await canvas.click({ position: { x: capX, y: capY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
  const city = ((await title.textContent()) ?? '').trim();

  // Every ward and institution is there, none folded into "+N more".
  const wards = page.getByTestId('inspector-wards').getByRole('button');
  const institutions = page.getByTestId('inspector-institutions').getByRole('button');
  expect(await wards.count()).toBeGreaterThan(0);
  expect(await institutions.count()).toBeGreaterThan(6);
  await expect(inspector).not.toContainText('more');
  void summary;

  // A ward: zoomed to, inspected on its own scope, outlined, with breadcrumbs back to city.
  const wardName = ((await wards.first().textContent()) ?? '').split(/[,·]/)[0]!.trim();
  await wards.first().click();
  await expect(title).toHaveText(wardName, { timeout: 15_000 });
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Ward');
  await expect(page.getByTestId('ward-outline')).toBeAttached();
  await expect(page.getByTestId('inspector-settlement')).toHaveCount(0);
  await expect(page.getByTestId('inspector-breadcrumbs')).toContainText(city);
  expect(Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThanOrEqual(16.5);
  await expect(inspector).toBeVisible();

  // Navigate back to the settlement via its breadcrumb, then click an institution to open a landmark.
  await page.getByTestId('inspector-breadcrumbs').getByRole('button', { name: city, exact: true }).click();
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });

  const landmarkButton = page.getByTestId('inspector-institutions').getByRole('button').first();
  const landmarkName = ((await landmarkButton.textContent()) ?? '').trim();
  await landmarkButton.click();
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Landmark', { timeout: 15_000 });
  await expect(title).not.toHaveText(wardName);
  expect(landmarkName.length).toBeGreaterThan(0);
  expect(Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThanOrEqual(17.5);
  // Scoped strictly to the landmark + its breadcrumbs (no dumped parent settlement card below).
  await expect(page.getByTestId('inspector-breadcrumbs')).toBeVisible();
  await expect(page.getByTestId('inspector-settlement')).toHaveCount(0);
  await expect(page.getByTestId('ward-outline')).toHaveCount(0);
});

test('the floating inspector can be grabbed, dragged, moved via keyboard or menu, and reset', async ({ page }) => {
  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const head = inspector.locator('.inspector-head');
  const title = page.getByTestId('inspector-title');
  const closeBtn = page.getByTestId('inspector-close');
  const handle = page.getByTestId('inspector-drag-handle');
  const moveMenu = page.getByTestId('inspector-move-menu');
  const live = page.getByTestId('inspector-move-live');
  const body = page.getByTestId('inspector-body');

  const kindIcon = page.getByTestId('inspector-kind');

  await canvas.click({ position: { x: 900, y: 460 } });
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
  await expect(inspector).not.toContainText('drag_indicator');
  await expect(inspector).not.toContainText('drag_pan');
  await expect(handle).toBeVisible();
  await expect(handle).toHaveText('');

  // Handle spans the header behind icon, title text, and close button (no icon or text chrome).
  const initialHeadBox = (await head.boundingBox())!;
  const initialHandleBox = (await handle.boundingBox())!;
  expect(Math.abs(initialHandleBox.width - initialHeadBox.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(initialHandleBox.height - initialHeadBox.height)).toBeLessThanOrEqual(2);

  const findEmptyHeaderPoint = async (): Promise<{ x: number; y: number }> => {
    const pt = await head.evaluate((headEl) => {
      const handleEl = headEl.querySelector<HTMLElement>('[data-testid="inspector-drag-handle"]');
      const closeEl = headEl.querySelector<HTMLElement>('[data-testid="inspector-close"]');
      if (!handleEl || !closeEl) return null;
      const hr = headEl.getBoundingClientRect();
      const cr = closeEl.getBoundingClientRect();
      const candidates = [
        { x: cr.left - 12, y: hr.top + hr.height * 0.5 },
        { x: cr.left - 36, y: hr.top + hr.height * 0.5 },
        { x: hr.left + 4, y: hr.top + 4 },
        { x: hr.left + hr.width * 0.5, y: hr.top + 3 },
      ];
      for (const c of candidates) {
        if (document.elementFromPoint(c.x, c.y) === handleEl) return c;
      }
      return null;
    });
    expect(pt).not.toBeNull();
    return pt!;
  };

  // Zero layout shift when hovering or focusing the header controls.
  const snapRects = async () => ({
    card: await inspector.boundingBox(),
    kind: await kindIcon.boundingBox(),
    title: await title.boundingBox(),
    handle: await handle.boundingBox(),
    close: await closeBtn.boundingBox(),
  });
  const baseRects = await snapRects();
  const emptyPt0 = await findEmptyHeaderPoint();
  await page.mouse.move(emptyPt0.x, emptyPt0.y);
  expect(await snapRects()).toEqual(baseRects);
  await handle.focus();
  expect(await snapRects()).toEqual(baseRects);
  await closeBtn.hover();
  expect(await snapRects()).toEqual(baseRects);
  await closeBtn.focus();
  expect(await snapRects()).toEqual(baseRects);

  // Header icon keeps its unobstructed hover tooltip (`title`) matching `data-kind`.
  const expectedKind = await kindIcon.getAttribute('data-kind');
  expect(expectedKind).toBeTruthy();
  await expect(kindIcon).toHaveAttribute('title', expectedKind!);
  const iconHitOk = await kindIcon.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return Boolean(hit && (hit === el || el.contains(hit)));
  });
  expect(iconHitOk).toBe(true);

  // Title text and body text remain selectable/copyable, and dragging the title does not drag the card.
  expect(await body.evaluate((el) => getComputedStyle(el).userSelect)).not.toBe('none');
  const titleMetrics = await title.evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + Math.min(12, r.width / 2), r.top + r.height / 2);
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    const selected = sel?.toString() ?? '';
    sel?.removeAllRanges();
    return {
      userSelect: cs.userSelect,
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      hitOk: Boolean(hit && (hit === el || el.contains(hit))),
      selected,
      text: el.textContent ?? '',
    };
  });
  expect(titleMetrics.userSelect).not.toBe('none');
  expect(titleMetrics.whiteSpace).not.toBe('nowrap');
  expect(titleMetrics.textOverflow).not.toBe('ellipsis');
  expect(titleMetrics.hitOk).toBe(true);
  expect(titleMetrics.selected.trim()).toBe(titleMetrics.text.trim());

  // Long titles wrap onto multiple lines without horizontal truncation.
  const wrapCheck = await head.evaluate((headEl) => {
    const titleEl = headEl.querySelector<HTMLElement>('[data-testid="inspector-title"]')!;
    const headingEl = headEl.querySelector<HTMLElement>('#inspector-title')!;
    const orig = titleEl.textContent ?? '';
    const beforeH = headEl.getBoundingClientRect().height;
    titleEl.textContent = 'High Citadel of Sovereign Tirilmar-by-the-Sea';
    const afterH = headEl.getBoundingClientRect().height;
    const clipped = headingEl.scrollWidth > headingEl.clientWidth + 1;
    titleEl.textContent = orig;
    return { beforeH, afterH, clipped };
  });
  expect(wrapCheck.afterH).toBeGreaterThan(wrapCheck.beforeH);
  expect(wrapCheck.clipped).toBe(false);

  // Dragging across the title selects text and does not reposition the inspector or open the move menu.
  const titleBox = (await title.boundingBox())!;
  await page.mouse.move(titleBox.x + 2, titleBox.y + titleBox.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(titleBox.x + Math.max(24, titleBox.width - 2), titleBox.y + titleBox.height * 0.5, { steps: 4 });
  await page.mouse.up();
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
  await expect(moveMenu).toBeHidden();
  await page.evaluate(() => window.getSelection()?.removeAllRanges());

  // Pointer drag on empty header space detaches from anchor and clamps within viewport without opening the menu.
  const dragPt1 = await findEmptyHeaderPoint();
  await page.mouse.move(dragPt1.x, dragPt1.y);
  await page.mouse.down();
  await page.mouse.move(dragPt1.x + 120, dragPt1.y + 80, { steps: 8 });
  await page.mouse.up();

  await expect(inspector).toHaveAttribute('data-repositioned', 'true');
  await expect(moveMenu).toBeHidden();
  const afterDrag = (await inspector.boundingBox())!;
  expect(Math.round(afterDrag.x - baseRects.card!.x)).toBeCloseTo(120, -1);
  expect(Math.round(afterDrag.y - baseRects.card!.y)).toBeCloseTo(80, -1);

  const vp = page.viewportSize()!;
  const dragPt2 = await findEmptyHeaderPoint();
  await page.mouse.move(dragPt2.x, dragPt2.y);
  await page.mouse.down();
  await page.mouse.move(vp.width + 300, vp.height + 300, { steps: 8 });
  await page.mouse.up();
  const clampedBox = (await inspector.boundingBox())!;
  expect(clampedBox.x).toBeGreaterThanOrEqual(0);
  expect(clampedBox.y).toBeGreaterThanOrEqual(0);
  expect(clampedBox.x + clampedBox.width).toBeLessThanOrEqual(vp.width + 1);
  expect(clampedBox.y + clampedBox.height).toBeLessThanOrEqual(vp.height + 1);

  // Dragging the empty header space moves the inspector without opening the move menu.
  const dragPt3 = await findEmptyHeaderPoint();
  await page.mouse.move(dragPt3.x, dragPt3.y);
  await page.mouse.down();
  await page.mouse.move(dragPt3.x - 140, dragPt3.y - 90, { steps: 8 });
  await page.mouse.up();
  await expect(moveMenu).toBeHidden();
  const afterHandleDrag = (await inspector.boundingBox())!;
  expect(afterHandleDrag.x).toBeLessThan(clampedBox.x - 50);
  await expect(live).toContainText('Inspector moved to');
  expect((await live.textContent()) ?? '').not.toMatch(/\d/);

  // Panning the map keeps a repositioned inspector fixed at its user-placed coordinates.
  await page.mouse.move(400, 400);
  await page.mouse.down();
  await page.mouse.move(520, 440, { steps: 6 });
  await page.mouse.up();
  expect(await inspector.boundingBox()).toEqual(afterHandleDrag);

  // Keyboard arrow keys and Home on the handle move and reset the inspector.
  await handle.focus();
  await page.keyboard.press('ArrowRight');
  const afterRight = (await inspector.boundingBox())!;
  expect(Math.round(afterRight.x - afterHandleDrag.x)).toBe(24);
  await expect(live).toContainText('Inspector moved right');

  await page.keyboard.press('ArrowDown');
  const afterDown = (await inspector.boundingBox())!;
  expect(Math.round(afterDown.y - afterRight.y)).toBe(24);

  await page.keyboard.press('Shift+ArrowLeft');
  const afterFastLeft = (await inspector.boundingBox())!;
  expect(Math.round(afterFastLeft.x - afterDown.x)).toBe(-80);

  await page.keyboard.press('Home');
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
  await expect(live).toContainText('Inspector position reset');

  // Single-pointer move menu: Escape closes only the menu; Dock right & Reset position work cleanly.
  const clickPt1 = await findEmptyHeaderPoint();
  await page.mouse.click(clickPt1.x, clickPt1.y);
  await expect(moveMenu).toBeVisible();
  await expect(handle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(moveMenu).toBeHidden();
  await expect(inspector).toBeVisible();
  await expect(handle).toBeFocused();

  const clickPt2 = await findEmptyHeaderPoint();
  await page.mouse.click(clickPt2.x, clickPt2.y);
  await expect(moveMenu).toBeVisible();
  await page.getByTestId('inspector-dock-right').click();
  await expect(moveMenu).toBeHidden();
  await expect(inspector).toHaveAttribute('data-repositioned', 'true');
  const dockedRight = (await inspector.boundingBox())!;
  expect(Math.round(vp.width - (dockedRight.x + dockedRight.width))).toBe(12);
  await expect(live).toContainText('Inspector docked right');

  // Clicking a different map item while docked updates content without closing/flashing the popover.
  await inspector.evaluate((el) => {
    (window as unknown as { __inspectorCloseToggles: number }).__inspectorCloseToggles = 0;
    el.addEventListener('toggle', (ev) => {
      if ((ev as ToggleEvent).newState === 'closed') {
        (window as unknown as { __inspectorCloseToggles: number }).__inspectorCloseToggles++;
      }
    });
  });
  await expect(canvas).toHaveAttribute('data-capital-screen-x', /.+/);
  const capX = Number(await canvas.getAttribute('data-capital-screen-x'));
  const capY = Number(await canvas.getAttribute('data-capital-screen-y'));
  await canvas.click({ position: { x: capX, y: capY } });
  await expect(page.getByTestId('inspector-settlement')).toBeVisible({ timeout: 10_000 });
  expect(await inspector.evaluate(() => (window as unknown as { __inspectorCloseToggles: number }).__inspectorCloseToggles)).toBe(0);
  expect(await inspector.boundingBox()).toEqual(dockedRight);

  const clickPt3 = await findEmptyHeaderPoint();
  await page.mouse.click(clickPt3.x, clickPt3.y);
  await page.getByTestId('inspector-reset-pos').click();
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');

  // Closing and reopening starts anchored again.
  await closeBtn.click();
  await expect(inspector).toBeHidden();
  await canvas.click({ position: { x: 900, y: 460 } });
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  await expect(inspector).toHaveAttribute('data-repositioned', 'false');
});
