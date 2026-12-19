import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type CDPSession, type Page } from '@playwright/test';
import { waitForWorld } from './helpers.js';
import { CHROMIUM_LAUNCH_ARGS, getWarmProfileDir } from './warm-cache.js';

test.describe.configure({ timeout: 240_000 });

async function launchMobileTouchContext(baseURL: string | undefined) {
  const warmDir = getWarmProfileDir();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-e2e-touch-'));
  if (fs.existsSync(path.join(warmDir, '.ready'))) {
    fs.cpSync(warmDir, tmpDir, {
      recursive: true,
      filter: (src) => {
        const name = path.basename(src);
        return (
          name !== '.ready' &&
          name !== 'SingletonLock' &&
          name !== 'SingletonCookie' &&
          name !== 'SingletonSocket'
        );
      },
    });
  }
  const ctx = await chromium.launchPersistentContext(tmpDir, {
    headless: true,
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    args: CHROMIUM_LAUNCH_ARGS,
  });
  return { ctx, tmpDir };
}

interface TouchDriver {
  tap(x: number, y: number, rollDx?: number, rollDy?: number): Promise<void>;
  panDrag(startX: number, startY: number, dx: number, dy: number, steps?: number): Promise<void>;
}

function createTouchDriver(page: Page, cdp: CDPSession): TouchDriver {
  return {
    async tap(x, y, rollDx = 0, rollDy = 0) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
      });
      if (rollDx !== 0 || rollDy !== 0) {
        await page.waitForTimeout(20);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + rollDx, y: y + rollDy, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
        });
      }
      await page.waitForTimeout(20);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    async panDrag(startX, startY, dx, dy, steps = 6) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: startX, y: startY, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
      });
      for (let step = 1; step <= steps; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            {
              x: Math.round(startX + (dx * step) / steps),
              y: Math.round(startY + (dy * step) / steps),
              radiusX: 12,
              radiusY: 12,
              force: 0.5,
              id: 1,
            },
          ],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(150);
    },
  };
}

async function verifyTapOpenAndOffscreenPan(page: Page, touch: TouchDriver): Promise<void> {
  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const lonBefore = Number(await canvas.getAttribute('data-center-lon'));
  const latBefore = Number(await canvas.getAttribute('data-center-lat'));
  await touch.tap(195, 422, 6, 6);
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(true);
  expect(Number(await canvas.getAttribute('data-center-lon'))).toBeCloseTo(lonBefore, 4);
  expect(Number(await canvas.getAttribute('data-center-lat'))).toBeCloseTo(latBefore, 4);

  const openBox = (await inspector.boundingBox())!;
  expect(openBox.x).toBeGreaterThanOrEqual(0);
  expect(openBox.x + openBox.width).toBeLessThanOrEqual(390.5);
  expect(openBox.y).toBeGreaterThanOrEqual(0);
  expect(openBox.y + openBox.height).toBeLessThanOrEqual(844.5);

  const posVis = await inspector.evaluate((el) =>
    getComputedStyle(el).getPropertyValue('position-visibility').trim(),
  );
  expect(posVis).toBe('always');
  const anchorBox = (await page.getByTestId('inspect-anchor').boundingBox())!;
  expect(anchorBox.width).toBeGreaterThan(0);
  expect(anchorBox.height).toBeGreaterThan(0);
  expect(anchorBox.x).toBeGreaterThanOrEqual(0);
  expect(anchorBox.y).toBeGreaterThanOrEqual(0);
  expect(anchorBox.x + anchorBox.width).toBeLessThanOrEqual(390.5);
  expect(anchorBox.y + anchorBox.height).toBeLessThanOrEqual(844.5);

  const openedTitle = ((await page.getByTestId('inspector-title').textContent()) ?? '').trim();
  const bodyBox = (await page.getByTestId('inspector-body').boundingBox())!;
  await page.evaluate(() => {
    (window as unknown as { __lastTouchTarget?: string }).__lastTouchTarget = '';
    window.addEventListener(
      'pointerdown',
      (ev) => {
        const t = ev.target as Element | null;
        (window as unknown as { __lastTouchTarget?: string }).__lastTouchTarget = t?.closest(
          '[data-testid="feature-inspector"]',
        )
          ? 'inspector'
          : (t?.tagName ?? 'none');
      },
      { capture: true, once: true },
    );
  });
  await touch.tap(Math.round(bodyBox.x + bodyBox.width * 0.5), Math.round(bodyBox.y + bodyBox.height * 0.5));
  expect(await page.evaluate(() => (window as unknown as { __lastTouchTarget?: string }).__lastTouchTarget)).toBe('inspector');
  await expect(page.getByTestId('inspector-title')).toHaveText(openedTitle);

  await touch.panDrag(340, 200, -300, 0);
  await expect(inspector).toBeHidden();
  expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(false);
  await touch.panDrag(40, 200, 300, 0);
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(true);
  await expect(page.getByTestId('inspector-title')).toHaveText(openedTitle);
}

async function verifyCloseTargetAndCapitalTap(page: Page, cdp: CDPSession, touch: TouchDriver): Promise<void> {
  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const closeBtn = page.getByTestId('inspector-close');
  const titleEl = page.getByTestId('inspector-title');
  const beforeBoxes = { card: await inspector.boundingBox(), title: await titleEl.boundingBox() };
  const closeCenter = await closeBtn.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
  });
  const hitsCloseCorners = await page.evaluate(({ x: cx, y: cy }) => {
    const btn = document.querySelector('[data-testid="inspector-close"]');
    if (!btn) return false;
    return [[-20, -20], [20, -20], [-20, 20], [20, 20]].every(([dx, dy]) => {
      const hit = document.elementFromPoint(cx + dx!, cy + dy!);
      return Boolean(hit && (hit === btn || btn.contains(hit)));
    });
  }, closeCenter);
  expect(hitsCloseCorners).toBe(true);
  expect(await inspector.boundingBox()).toEqual(beforeBoxes.card);
  expect(await titleEl.boundingBox()).toEqual(beforeBoxes.title);

  await page.touchscreen.tap(closeCenter.x, closeCenter.y);
  await expect(inspector).toBeHidden();

  await expect(canvas).toHaveAttribute('data-capital-screen-x', /.+/);
  let capX = Number(await canvas.getAttribute('data-capital-screen-x'));
  let capY = Number(await canvas.getAttribute('data-capital-screen-y'));
  if (capX < 48 || capX > 342 || capY < 60 || capY > 740) {
    const dx = Math.max(-140, Math.min(140, 195 - capX));
    const dy = Math.max(-220, Math.min(220, 380 - capY));
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 195, y: 420, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: 195 + dx, y: 420 + dy, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(150);
    capX = Number(await canvas.getAttribute('data-capital-screen-x'));
    capY = Number(await canvas.getAttribute('data-capital-screen-y'));
  }
  await touch.tap(Math.round(capX) + 10, Math.round(capY), 4, -3);
  await expect(inspector).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
  await expect(page.getByTestId('inspector-settlement')).toBeVisible();
  await closeBtn.tap();
  await expect(inspector).toBeHidden();
}

async function verifyPanPinchAndNarrowViewports(page: Page, cdp: CDPSession, touch: TouchDriver): Promise<void> {
  const canvas = page.getByTestId('map-canvas');
  const inspector = page.getByTestId('feature-inspector');
  const panLonBefore = Number(await canvas.getAttribute('data-center-lon'));
  await touch.panDrag(150, 400, 90, 0, 5);
  await page.waitForTimeout(50);
  expect(Math.abs(Number(await canvas.getAttribute('data-center-lon')) - panLonBefore)).toBeGreaterThan(0.5);
  await expect(inspector).toBeHidden();

  const zoomBefore = Number(await canvas.getAttribute('data-zoom'));
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: 140, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 1 },
      { x: 250, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 2 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: 90, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 1 },
      { x: 300, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 2 },
    ],
  });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(200);
  expect(Number(await canvas.getAttribute('data-zoom'))).toBeGreaterThan(zoomBefore + 0.2);
  await expect(inspector).toBeHidden();

  await touch.tap(195, 422, 5, 5);
  await expect(inspector).toBeVisible({ timeout: 10_000 });

  for (const vp of [{ width: 360, height: 800 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(vp);
    await page.waitForTimeout(200);
    for (const [tx, ty] of [[36, 220], [vp.width - 36, 220]] as const) {
      await touch.tap(tx, ty, 4, 4);
      await expect(inspector).toBeVisible({ timeout: 10_000 });
      const box = (await inspector.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5);
    }
  }
}

test('mobile touch controls open, close, and keep the Feature Inspector usable without pan jitter or overflow', async ({
  baseURL,
}) => {
  const { ctx, tmpDir } = await launchMobileTouchContext(baseURL);
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const locUrl = msg.location().url ?? '';
        if (locUrl.includes('fonts.googleapis.com') || locUrl.includes('fonts.gstatic.com')) return;
        consoleErrors.push(msg.text());
      }
    });

    await page.goto('/');
    await waitForWorld(page);
    await expect(page.getByTestId('map-canvas')).toHaveAttribute('data-pending-tiles', '0', { timeout: 60_000 });
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('feature-inspector')).toBeHidden();

    const cdp = await ctx.newCDPSession(page);
    const touch = createTouchDriver(page, cdp);

    await verifyTapOpenAndOffscreenPan(page, touch);
    await verifyCloseTargetAndCapitalTap(page, cdp, touch);
    await verifyPanPinchAndNarrowViewports(page, cdp, touch);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
