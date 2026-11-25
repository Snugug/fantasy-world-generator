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

async function verifyTreeRovingTabindex(page: Page, canvas: Locator, nav: Locator): Promise<void> {
  const tree = nav.getByTestId('map-a11y-tree');
  await expect(tree).toHaveAttribute('role', 'tree');
  await expect(tree).toHaveAttribute('aria-describedby', 'map-tree-help');

  const treeItems = tree.locator('[role="treeitem"]');
  expect(await treeItems.count()).toBeGreaterThan(5);

  const tabbableCount = await tree.locator('[role="treeitem"][tabindex="0"]').count();
  expect(tabbableCount).toBe(1);

  // Real Tab order: map-skip-link -> <canvas> -> 1 single Tab stop for the entire tree -> map-nav-hud
  const skipLink = page.getByTestId('map-skip-link');
  await skipLink.focus();
  await page.keyboard.press('Tab');
  await expect(canvas).toBeFocused();

  await page.keyboard.press('Tab');
  const firstFocusedInTree = await page.evaluate(() => ({
    role: document.activeElement?.getAttribute('role'),
    kind: document.activeElement?.getAttribute('data-map-feature-kind'),
    id: document.activeElement?.getAttribute('data-map-feature-id'),
    insideTree: Boolean(document.activeElement?.closest('[data-testid="map-a11y-tree"]')),
  }));
  expect(firstFocusedInTree.insideTree).toBe(true);
  expect(firstFocusedInTree.role).toBe('treeitem');

  // One more Tab MUST exit the entire tree immediately to map-nav-hud (not step through 240+ locations!)
  await page.keyboard.press('Tab');
  const afterTreeFocus = await page.evaluate(() => ({
    testId: document.activeElement?.getAttribute('data-testid'),
    insideTree: Boolean(document.activeElement?.closest('[data-testid="map-a11y-tree"]')),
    insideHud: Boolean(document.activeElement?.closest('[data-testid="map-nav-hud"]')),
  }));
  expect(afterTreeFocus.insideTree).toBe(false);
  expect(afterTreeFocus.insideHud).toBe(true);

  // Shift+Tab returns straight back into the active treeitem
  await page.keyboard.press('Shift+Tab');
  const backInTreeId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  expect(backInTreeId).toBe(firstFocusedInTree.id);
}

async function verifyTreeKeyboardNavigation(
  page: Page,
  canvas: Locator,
  nav: Locator,
): Promise<{
  firstRealm: Locator;
  firstRealmCity: Locator;
  targetCity: Locator;
  otherCityName: string;
}> {
  const tree = nav.getByTestId('map-a11y-tree');
  const realmButtons = tree.locator('button[data-map-feature-kind="realm"]');
  expect(await realmButtons.count()).toBeGreaterThan(1);

  const firstRealm = realmButtons.first();
  const firstRealmId = await firstRealm.getAttribute('data-map-feature-id');
  const firstRealmName = ((await firstRealm.textContent()) ?? '').trim();
  const firstRealmGroup = tree.locator(`ul[role="group"][aria-label="${firstRealmName} settlements"]`);
  const firstRealmCity = firstRealmGroup.locator('button[data-map-feature-kind="city"]').first();
  const firstRealmCityName = ((await firstRealmCity.textContent()) ?? '').trim();

  await firstRealm.focus();
  await expect(firstRealm).toBeFocused();
  await expect(firstRealm).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRealm).toHaveAttribute('aria-level', '1');

  // ArrowDown moves from Realm -> City (centering it)
  await page.keyboard.press('ArrowDown');
  await expect(firstRealmCity).toBeFocused();
  await expect(firstRealmCity).toHaveAttribute('aria-level', '2');
  await expect(page.getByTestId('inspector-settlement')).toContainText(firstRealmCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-focus-badge')).toContainText(firstRealmCityName);
  await expect(page.getByTestId('map-live-region')).toContainText(firstRealmCityName);

  // ArrowLeft from city moves up to parent realm; ArrowLeft on expanded realm collapses it
  await page.keyboard.press('ArrowLeft');
  await expect(firstRealm).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(firstRealm).toBeFocused();
  await expect(firstRealm).toHaveAttribute('aria-expanded', 'false');
  await expect(firstRealmGroup).toHaveAttribute('hidden', 'until-found');
  await expect(page.getByTestId('map-live-region')).toContainText(`Collapsed ${firstRealmName}`);

  // Tabbing out of collapsed realm skips straight to HUD; Shift+Tab returns to collapsed realm
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('map-find-button')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(firstRealm).toBeFocused();

  // ArrowRight expands collapsed realm (without panning the canvas); second ArrowRight moves to first child city
  const centerBeforeTreeArrow = await getCameraCenter(canvas);
  await page.keyboard.press('ArrowRight');
  await expect(firstRealm).toBeFocused();
  await expect(firstRealm).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRealmGroup).not.toHaveAttribute('hidden', 'until-found');
  await expect(page.getByTestId('map-live-region')).toContainText(`Expanded ${firstRealmName}`);
  const centerAfterExpand = await getCameraCenter(canvas);
  expect(centerAfterExpand).toEqual(centerBeforeTreeArrow);

  await page.keyboard.press('ArrowRight');
  await expect(firstRealmCity).toBeFocused();

  // PageDown jumps to next realm; PageUp jumps back to previous realm
  await page.keyboard.press('PageDown');
  const secondRealmId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  expect(secondRealmId).toBeTruthy();
  expect(secondRealmId).not.toBe(firstRealmId);
  await expect(tree.locator(`[data-map-feature-id="${secondRealmId}"]`)).toHaveAttribute(
    'aria-level',
    '1',
  );

  await page.keyboard.press('PageUp');
  await expect(firstRealm).toBeFocused();

  // Type-ahead jumps to a matching visible node
  const secondRealm = realmButtons.nth(1);
  const secondRealmName = ((await secondRealm.textContent()) ?? '').trim();
  const typeAheadChar = secondRealmName.charAt(0).toLowerCase();
  if (/[a-z]/i.test(typeAheadChar)) {
    await page.keyboard.press(typeAheadChar);
    const matchedName = await page.evaluate(
      () => document.activeElement?.textContent?.trim() ?? '',
    );
    expect(matchedName.toLowerCase().startsWith(typeAheadChar)).toBe(true);
  }

  // Verify collapsed realm auto-expands via beforematch + Find-in-Page / selection
  const firstRealmCityCount = await firstRealmGroup
    .locator('button[data-map-feature-kind="city"]')
    .count();
  const collapsedCity =
    firstRealmCityCount > 1
      ? firstRealmGroup.locator('button[data-map-feature-kind="city"]').nth(1)
      : firstRealmCity;
  const collapsedCityId = await collapsedCity.getAttribute('data-map-feature-id');
  const collapsedCityName = ((await collapsedCity.textContent()) ?? '').trim();

  await firstRealm.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(firstRealm).toHaveAttribute('aria-expanded', 'false');
  await expect(firstRealmGroup).toHaveAttribute('hidden', 'until-found');

  // Chromium's Ctrl+F dispatches `beforematch` on hidden="until-found" containers before selecting text
  await firstRealmGroup.dispatchEvent('beforematch');
  await expect(firstRealm).toHaveAttribute('aria-expanded', 'true');
  await expect(firstRealmGroup).not.toHaveAttribute('hidden', 'until-found');

  const collapsedFind = await page.evaluate((query) => {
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
  }, collapsedCityName);
  expect(collapsedFind.ok).toBe(true);
  expect(collapsedFind.selectedText.toLowerCase()).toContain(collapsedCityName.toLowerCase());
  expect(collapsedFind.matchedId).toBe(collapsedCityId);

  await expect(collapsedCity).toBeFocused();
  await expect(collapsedCity).toHaveAttribute('tabindex', '0');
  await expect(page.getByTestId('map-focus-badge')).toContainText(collapsedCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(collapsedCityName, {
    timeout: 10_000,
  });

  const cityButtons = tree.locator('button[data-map-feature-kind="city"]');
  const targetCity = cityButtons.nth(2);
  const otherCityName = ((await cityButtons.nth(1).textContent()) ?? '').trim();

  // Only 1 tabbable treeitem exists after navigation
  expect(await tree.locator('[role="treeitem"][tabindex="0"]').count()).toBe(1);

  return {
    firstRealm,
    firstRealmCity,
    targetCity,
    otherCityName,
  };
}

async function verifyStreetZoomAndKeyboardNav(
  page: Page,
  canvas: Locator,
  nav: Locator,
  cityButton: Locator,
  searchCityName: string,
): Promise<void> {
  const cityFeatureId = await cityButton.getAttribute('data-map-feature-id');
  expect(cityFeatureId).toBeTruthy();
  const cityName = ((await cityButton.textContent()) ?? '').trim();
  const settlementId = cityFeatureId!.replace(/^city-/, '');

  // 1. Inside tree: +/- zoom keys work without moving camera via arrows (arrows navigate tree, not pan!)
  await cityButton.focus();
  await expect(cityButton).toBeFocused();
  await expect(cityButton).toHaveAttribute('tabindex', '0');

  const zoomBeforeCityKey = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('=');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThan(zoomBeforeCityKey);
  const zoomAfterPlus = Number(await canvas.getAttribute('data-zoom'));
  await page.keyboard.press('-');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeLessThan(zoomAfterPlus);
  await expect(cityButton).toBeFocused();

  // 2. Pressing '/' opens MapLocationFinder, supports searching/jumping, and Esc restores focus
  await page.keyboard.press('/');
  const finder = page.getByTestId('map-location-finder');
  await expect(finder).toBeVisible();
  const finderInput = page.getByTestId('map-location-search');
  await expect(finderInput).toBeFocused();
  await expect(finderInput).toHaveAttribute('id', 'map-location-search');
  await expect(finderInput).toHaveAttribute('name', 'mapLocationSearch');

  // Tab stays trapped inside the location finder dialog (never lands on listbox or leaks behind)
  await expect(page.getByTestId('map-location-listbox')).toHaveAttribute('tabindex', '-1');
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('map-location-close')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(finderInput).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('map-location-close')).toBeFocused();

  // Escape from finder returns focus to the previous city button
  await page.keyboard.press('Escape');
  await expect(finder).toHaveCount(0);
  await expect(cityButton).toBeFocused();

  // Reopen '/', jump to another city, then jump back to target city and drill in with Enter
  await page.keyboard.press('/');
  await expect(finderInput).toBeFocused();
  await page.keyboard.type(searchCityName);
  await page.keyboard.press('Enter');
  await expect(finder).toHaveCount(0);
  await expect(page.getByTestId('map-focus-badge')).toContainText(searchCityName);
  const searchedFocusedId = await page.evaluate(
    () => document.activeElement?.getAttribute('data-map-feature-id') ?? null,
  );
  expect(searchedFocusedId).toBeTruthy();

  // Jump back to target city via '/' and press Enter again to drill into street view
  await page.keyboard.press('/');
  await expect(finderInput).toBeFocused();
  await page.keyboard.type(cityName);
  await page.keyboard.press('Enter');
  await expect(finder).toHaveCount(0);
  await expect(cityButton).toBeFocused();

  // 3. Activating the city (Enter) zooms to street level, shifts focus into its wards/landmarks, and announces districts
  const macroZoomBeforeEnter = Number(await canvas.getAttribute('data-zoom'));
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

  await expect(cityButton).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('map-back-button')).toBeVisible();

  // Wait for auto-focus shift into the city's first ward/landmark and announcement of districts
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

  await expect(page.getByTestId('map-live-region')).toContainText(/wards.*landmarks/i);

  // Neighboring cities' wards/landmarks must NOT spill into the active city's street view
  const foreignStreetCount = await page.evaluate((sid) => {
    const btns = Array.from(
      document.querySelectorAll(
        'button[data-map-feature-kind="ward"], button[data-map-feature-kind="landmark"]',
      ),
    );
    return btns.filter((el) => {
      const id = el.getAttribute('data-map-feature-id') ?? '';
      return !id.startsWith(`ward-${sid}-`) && !id.startsWith(`landmark-${sid}-`);
    }).length;
  }, settlementId);
  expect(foreignStreetCount).toBe(0);

  const firstStreetName = await page.evaluate(
    () => document.activeElement?.textContent?.trim() ?? '',
  );
  await expect(page.getByTestId('map-focus-badge')).toContainText(firstStreetName);

  // ArrowDown moves to the next street feature inside the tree and announces it
  if ((await streetButtons.count()) > 1) {
    await page.keyboard.press('ArrowDown');
    const secondStreetName = await page.evaluate(
      () => document.activeElement?.textContent?.trim() ?? '',
    );
    expect(secondStreetName.length).toBeGreaterThan(0);
    expect(secondStreetName).not.toBe(firstStreetName);
    await expect(page.getByTestId('map-live-region')).toContainText(secondStreetName);
    await expect(page.getByTestId('map-focus-badge')).toContainText(secondStreetName);

    // Tabbing from a street item STILL exits the tree straight to map-nav-hud (1 Tab stop!)
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('map-back-button')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
  }

  // 4. Pressing Escape from street view steps back out to macro zoom and restores focus to the city button
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeCloseTo(macroZoomBeforeEnter, 1);
  await expect(cityButton).toBeFocused();
  await expect(cityButton).toHaveAttribute('tabindex', '0');
  await expect(page.getByTestId('map-live-region')).toContainText('Returned to world view');
  await expect(page.getByTestId('map-back-button')).toHaveCount(0);

  // Re-enter street view, verify ArrowLeft from ward -> city -> macro zoom, and also verify clicking Back (Esc) button
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(14.5);
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () => document.activeElement?.getAttribute('data-map-feature-kind') ?? '',
        ),
      { timeout: 10_000 },
    )
    .toMatch(/^(ward|landmark)$/);
  await page.keyboard.press('ArrowLeft');
  await expect(cityButton).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeCloseTo(macroZoomBeforeEnter, 1);
  await expect(cityButton).toBeFocused();

  await page.keyboard.press('Enter');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeGreaterThanOrEqual(14.5);
  const backButton = page.getByTestId('map-back-button');
  await expect(backButton).toBeVisible();
  await backButton.click();
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-zoom')), { timeout: 10_000 })
    .toBeCloseTo(macroZoomBeforeEnter, 1);
  await expect(cityButton).toBeFocused();

  // 5. Keyboard pan & zoom on the canvas itself
  await canvas.focus();
  await expect(canvas).toBeFocused();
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

  const latBeforePan = Number(await canvas.getAttribute('data-center-lat'));
  await page.keyboard.press('ArrowUp');
  await expect
    .poll(async () => Math.abs(Number(await canvas.getAttribute('data-center-lat')) - latBeforePan), {
      timeout: 10_000,
    })
    .toBeGreaterThan(1e-4);
  await expect(page.getByTestId('map-live-region')).toContainText('Panned map north');

  // Reset view via '0'
  await page.keyboard.press('0');
  await expect(page.getByTestId('map-live-region')).toContainText('Reset map view');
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

  // Real window.find() in native HTML-in-Canvas mode selects inside .map-a11y-btn and moves activeElement to the matched city button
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
  await expect(page.getByTestId('inspector-settlement')).toContainText(thirdCityName, {
    timeout: 10_000,
  });
  await expect(page.getByTestId('map-live-region')).toContainText(thirdCityName);
  const centerAfterThird = await getCameraCenter(canvas);
  expect(
    Math.hypot(centerAfterThird.lon - centerAfterSecond.lon, centerAfterThird.lat - centerAfterSecond.lat),
  ).toBeGreaterThan(0.05);

  await verifyTreeRovingTabindex(page, canvas, navInsideCanvas);
  const { targetCity } = await verifyTreeKeyboardNavigation(page, canvas, navInsideCanvas);
  await verifyStreetZoomAndKeyboardNav(page, canvas, navInsideCanvas, targetCity, secondCityName);

  // Verify P2 heading hierarchy and Style & Overlays Escape dismissal
  const toggleStyleBtn = page.getByTestId('toggle-style-panel');
  await toggleStyleBtn.click();
  await expect(toggleStyleBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('heading', { level: 2, name: 'Style & Overlays' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Atlas' })).toBeVisible();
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

  // Simulate Find-in-Page (Ctrl+F) selecting text inside the third city button -> auto-centers and moves focus to it
  const thirdCity = cityButtons.nth(2);
  const thirdCityName = ((await thirdCity.textContent()) ?? '').trim();
  await simulateFindInPageSelection(thirdCity);
  await expect(thirdCity).toBeFocused();
  await expect(focusBadge).toContainText(thirdCityName);
  await expect(page.getByTestId('inspector-settlement')).toContainText(thirdCityName, {
    timeout: 10_000,
  });

  await verifyTreeRovingTabindex(page, canvas, nav);
  await verifyTreeKeyboardNavigation(page, canvas, nav);
  await verifyStreetZoomAndKeyboardNav(page, canvas, nav, thirdCity, secondCityName);

  expect(pageErrors).toEqual([]);
});
