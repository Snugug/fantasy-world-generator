import { expect, test, type Locator, type Page } from '@playwright/test';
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

async function verifySkipLinkVisibleOnFocus(page: Page, canvas: Locator): Promise<void> {
  const skipLink = page.getByTestId('map-skip-link');
  await expect(canvas.locator('[data-testid="map-skip-link"]')).toHaveCount(0);
  await expect(skipLink).toHaveAttribute('href', '#studio-controls-start');
  await skipLink.focus();
  await expect(skipLink).toBeVisible();
  const skipBox = await skipLink.boundingBox();
  expect(skipBox).not.toBeNull();
  expect(skipBox!.width).toBeGreaterThan(40);
  expect(skipBox!.height).toBeGreaterThan(16);
  const isTopmostHitTarget = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') === 'map-skip-link',
    { x: skipBox!.x + skipBox!.width * 0.5, y: skipBox!.y + skipBox!.height * 0.5 },
  );
  expect(isTopmostHitTarget).toBe(true);
}

async function verifyStreetZoomAndKeyboardNav(
  page: Page,
  canvas: Locator,
  nav: Locator,
  cityButton: Locator,
): Promise<void> {
  // Activating the city (Enter) zooms to street level and exposes wards/landmarks
  await cityButton.focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(14.5);

  const streetButtons = nav.locator(
    'button[data-map-feature-kind="ward"], button[data-map-feature-kind="landmark"]',
  );
  await expect
    .poll(async () => await streetButtons.count(), { timeout: 15_000 })
    .toBeGreaterThan(0);

  const firstStreetFeature = streetButtons.first();
  const streetName = ((await firstStreetFeature.textContent()) ?? '').trim();
  await firstStreetFeature.focus();
  await expect(page.getByTestId('map-live-region')).toContainText(streetName);
  await expect(page.getByTestId('map-focus-badge')).toContainText(streetName);

  // Keyboard pan & zoom on the canvas itself
  await canvas.focus();
  const zoomBefore = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('-');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeLessThan(zoomBefore);

  const lonBeforePan = Number(await canvas.getAttribute('data-center-lon'));
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => Math.abs(Number(await canvas.getAttribute('data-center-lon')) - lonBeforePan), {
      timeout: 10_000,
    })
    .toBeGreaterThan(1e-4);
}

test('native HTML-in-Canvas mode (Chromium 158): mounts inside <canvas content="drawable">, never loads fallback overlay, and drives real requestPaint + texElementSubImage2D + updateElementGeometry', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const overlayWarnings: string[] = [];
  const fallbackChunkRequests: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (
      msg.type() === 'warning' &&
      (msg.text().includes('HtmlOverlayPass') || msg.text().includes('HTML-in-Canvas'))
    ) {
      overlayWarnings.push(msg.text());
    }
  });
  page.on('request', (req) => {
    if (req.url().includes('MapA11yFallbackOverlay')) {
      fallbackChunkRequests.push(req.url());
    }
  });

  // Spy on Chromium 158's real native HTML-in-Canvas methods without replacing or shimming them.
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

  // Skip link lives outside <canvas> above studio rails and becomes visible when focused
  await verifySkipLinkVisibleOnFocus(page, canvas);

  // Semantic nav is mounted directly inside <canvas>
  const navInsideCanvas = canvas.locator('> [data-testid="map-a11y-nav"]');
  await expect(navInsideCanvas).toHaveCount(1);

  const cityButtons = navInsideCanvas.locator('button[data-map-feature-kind="city"]');
  expect(await cityButtons.count()).toBeGreaterThan(2);

  // Focusing the first city inside <canvas> centers it, updates inspector + live region, and drives real HTML-in-Canvas upload + geometry
  const firstCity = cityButtons.first();
  const firstCityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  await expect(page.getByTestId('inspector-settlement')).toContainText(firstCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(firstCityName);
  await expect(page.getByTestId('map-focus-badge')).toContainText(firstCityName);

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
  await expect(page.getByTestId('inspector-settlement')).toContainText(secondCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(secondCityName);
  const centerAfterSecond = await getCameraCenter(canvas);
  expect(
    Math.hypot(centerAfterSecond.lon - centerAfterFirst.lon, centerAfterSecond.lat - centerAfterFirst.lat),
  ).toBeGreaterThan(0.05);

  // Find-in-Page (selectionchange) inside <canvas> auto-centers the third city
  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  await simulateFindInPageSelection(thirdCity);
  await expect(page.getByTestId('inspector-settlement')).toContainText(thirdCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(thirdCityName);
  const centerAfterThird = await getCameraCenter(canvas);
  expect(
    Math.hypot(centerAfterThird.lon - centerAfterSecond.lon, centerAfterThird.lat - centerAfterSecond.lat),
  ).toBeGreaterThan(0.05);

  await verifyStreetZoomAndKeyboardNav(page, canvas, navInsideCanvas, thirdCity);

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

test('fallback mode (Firefox/Safari without HTML-in-Canvas): loads fallback overlay, honors skip link, centers in unobstructed viewport, supports Find-in-Page, street zoom, and keyboard pan/zoom', async ({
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

  // Simulate browsers without HTML-in-Canvas (Firefox/Safari) by removing HTMLCanvasElement.prototype.content
  await page.addInitScript(() => {
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).content;
  });

  await page.goto('/');
  await waitForWorld(page, WORLD_TIMEOUT);

  const hasContentApi = await page.evaluate(() => 'content' in HTMLCanvasElement.prototype);
  expect(hasContentApi).toBe(false);

  const canvas = page.getByTestId('map-canvas');
  const nav = page.getByTestId('map-a11y-nav');

  // Fallback overlay chunk must be requested and mounted when HTML-in-Canvas is absent
  expect(fallbackChunkRequests.length).toBeGreaterThan(0);
  await expect(canvas).not.toHaveAttribute('content', 'drawable');
  await expect(page.getByTestId('map-a11y-fallback-overlay')).toBeAttached();
  await expect(nav).toBeAttached();

  // Skip link lives outside fallback overlay above studio rails and becomes visible when focused
  await verifySkipLinkVisibleOnFocus(page, canvas);

  // Cities exist as native buttons inside the accessible nav
  const cityButtons = nav.locator('button[data-map-feature-kind="city"]');
  const cityCount = await cityButtons.count();
  expect(cityCount).toBeGreaterThan(2);

  // Focusing the first city centers it in the unobstructed viewport, updates FeatureInspector, shows focus badge, and announces it
  const firstCity = cityButtons.first();
  const firstCityName = ((await firstCity.textContent()) ?? '').trim();
  await firstCity.focus();

  const focusBadge = page.getByTestId('map-focus-badge');
  await expect(focusBadge).toBeVisible();
  await expect(focusBadge).toContainText(firstCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(firstCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(firstCityName);

  // Verify the Atlas panel is open and the focus badge is centered in the unobstructed viewport (not covered by Atlas)
  const atlasToggle = page.getByTestId('toggle-generator-panel');
  await expect(atlasToggle).toHaveAttribute('aria-expanded', 'true');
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
    // Must not be covered by the Atlas panel on the left
    expect(badgeBox.x).toBeGreaterThan(atlasRight);
    // Desktop insets with Atlas open and Layers collapsed: left=380, right=28 -> unobstructed center X
    const expectedUnobstructedCenterX = 380 + (canvasBox.width - 380 - 28) * 0.5;
    expect(Math.abs(badgeCenterX - expectedUnobstructedCenterX)).toBeLessThan(30);
    // Noticeably right of the raw canvas midpoint because the left Atlas panel occupies ~380px
    expect(badgeCenterX).toBeGreaterThan(canvasBox.x + canvasBox.width * 0.5);
    expect(badgeBox.y).toBeGreaterThanOrEqual(24);
    expect(badgeBox.y + badgeBox.height).toBeLessThanOrEqual(canvasBox.height - 56);
  }

  // Focusing a different city changes camera center to that city
  const centerAfterFirst = await getCameraCenter(canvas);
  const secondCity = cityButtons.nth(1);
  const secondCityName = ((await secondCity.textContent()) ?? '').trim();
  await secondCity.focus();

  await expect(focusBadge).toContainText(secondCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(secondCityName, {
    timeout: 10_000,
  });
  const centerAfterSecond = await getCameraCenter(canvas);
  expect(
    Math.hypot(centerAfterSecond.lon - centerAfterFirst.lon, centerAfterSecond.lat - centerAfterFirst.lat),
  ).toBeGreaterThan(0.05);

  // Simulate Find-in-Page (Ctrl+F) selecting text inside the third city button -> auto-centers it
  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  await simulateFindInPageSelection(thirdCity);
  await expect(focusBadge).toContainText(thirdCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(thirdCityName, {
    timeout: 10_000,
  });

  await verifyStreetZoomAndKeyboardNav(page, canvas, nav, thirdCity);

  expect(pageErrors).toEqual([]);
});
