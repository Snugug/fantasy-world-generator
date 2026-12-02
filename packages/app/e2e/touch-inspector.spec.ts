import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import { waitForWorld } from './helpers.js';
import { CHROMIUM_LAUNCH_ARGS, getWarmProfileDir } from './warm-cache.js';

test.describe.configure({ timeout: 240_000 });

test('mobile touch controls open, close, and keep the Feature Inspector usable without pan jitter or overflow', async ({
  baseURL,
}) => {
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
    const canvas = page.getByTestId('map-canvas');
    await expect(canvas).toHaveAttribute('data-pending-tiles', '0', { timeout: 60_000 });
    await page.waitForTimeout(1000);

    const inspector = page.getByTestId('feature-inspector');
    await expect(inspector).toBeHidden();

    const cdp = await ctx.newCDPSession(page);
    const dispatchFingerTap = async (x: number, y: number, rollDx = 0, rollDy = 0) => {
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
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
    };

    // 1. Realistic finger-roll tap (8.6px roll > old 6px cutoff) opens inspector with zero camera drift
    const lonBefore = Number(await canvas.getAttribute('data-center-lon'));
    const latBefore = Number(await canvas.getAttribute('data-center-lat'));
    await dispatchFingerTap(195, 422, 6, 6);
    await expect(inspector).toBeVisible({ timeout: 10_000 });
    expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(true);
    expect(Number(await canvas.getAttribute('data-center-lon'))).toBeCloseTo(lonBefore, 4);
    expect(Number(await canvas.getAttribute('data-center-lat'))).toBeCloseTo(latBefore, 4);

    const openBox = (await inspector.boundingBox())!;
    expect(openBox.x).toBeGreaterThanOrEqual(0);
    expect(openBox.x + openBox.width).toBeLessThanOrEqual(390.5);
    expect(openBox.y).toBeGreaterThanOrEqual(0);
    expect(openBox.y + openBox.height).toBeLessThanOrEqual(844.5);

    // WebKit regression guard: position-visibility must be `always` with a non-empty in-viewport anchor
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

    // Touch tap inside the open inspector body must hit the inspector (never fall through to canvas)
    const openedTitle = ((await page.getByTestId('inspector-title').textContent()) ?? '').trim();
    const bodyBox = (await page.getByTestId('inspector-body').boundingBox())!;
    const bodyTapX = Math.round(bodyBox.x + bodyBox.width * 0.5);
    const bodyTapY = Math.round(bodyBox.y + bodyBox.height * 0.5);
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
    await dispatchFingerTap(bodyTapX, bodyTapY);
    expect(await page.evaluate(() => (window as unknown as { __lastTouchTarget?: string }).__lastTouchTarget)).toBe(
      'inspector',
    );
    await expect(page.getByTestId('inspector-title')).toHaveText(openedTitle);

    // Panning the inspected place off-screen (> 64px outside viewport) hides the anchored popover,
    // and panning back brings it right back without losing the inspected place.
    const panDrag = async (startX: number, startY: number, dx: number, dy: number) => {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: startX, y: startY, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
      });
      for (let step = 1; step <= 6; step++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            {
              x: Math.round(startX + (dx * step) / 6),
              y: Math.round(startY + (dy * step) / 6),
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
    };
    // Tap was at x=195 on 390px viewport; dragging left by -300px moves anchor to ~-105 (< -64px).
    // Drag on canvas above the inspector card (y=200) so the pan gesture targets the canvas.
    await panDrag(340, 200, -300, 0);
    await expect(inspector).toBeHidden();
    expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(false);
    await panDrag(40, 200, 300, 0);
    await expect(inspector).toBeVisible({ timeout: 10_000 });
    expect(await inspector.evaluate((el) => el.matches(':popover-open'))).toBe(true);
    await expect(page.getByTestId('inspector-title')).toHaveText(openedTitle);

    // 2. Close button provides >= 44x44 coarse-pointer hit area with zero layout shift, and tap closes inspector
    const closeBtn = page.getByTestId('inspector-close');
    const titleEl = page.getByTestId('inspector-title');
    const beforeBoxes = {
      card: await inspector.boundingBox(),
      title: await titleEl.boundingBox(),
    };
    const closeCenter = await closeBtn.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
    });
    const hitsCloseCorners = await page.evaluate(({ x: cx, y: cy }) => {
      const btn = document.querySelector('[data-testid="inspector-close"]');
      if (!btn) return false;
      const offsets = [
        [-20, -20],
        [20, -20],
        [-20, 20],
        [20, 20],
      ];
      return offsets.every(([dx, dy]) => {
        const hit = document.elementFromPoint(cx + dx!, cy + dy!);
        return Boolean(hit && (hit === btn || btn.contains(hit)));
      });
    }, closeCenter);
    expect(hitsCloseCorners).toBe(true);
    expect(await inspector.boundingBox()).toEqual(beforeBoxes.card);
    expect(await titleEl.boundingBox()).toEqual(beforeBoxes.title);

    await page.touchscreen.tap(closeCenter.x, closeCenter.y);
    await expect(inspector).toBeHidden();

    // 3. Coarse fingertip tap 10px off-center from a capital with finger roll still inspects the Capital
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
    await dispatchFingerTap(Math.round(capX) + 10, Math.round(capY), 4, -3);
    await expect(inspector).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('inspector-kind')).toHaveAttribute('data-kind', 'Capital');
    await expect(page.getByTestId('inspector-settlement')).toBeVisible();

    await closeBtn.tap();
    await expect(inspector).toBeHidden();

    // 4. Single-finger touch pan moves camera without opening inspector; two-finger pinch zooms without opening
    const panLonBefore = Number(await canvas.getAttribute('data-center-lon'));
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: 150, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
    });
    for (let step = 1; step <= 5; step++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: 150 + step * 18, y: 400, radiusX: 12, radiusY: 12, force: 0.5, id: 1 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(200);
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

    // Immediate tap right after pinch-zoom still opens inspector cleanly
    await dispatchFingerTap(195, 422, 5, 5);
    await expect(inspector).toBeVisible({ timeout: 10_000 });

    // 5. Narrow 360x800 and 320x568 phone viewports: inspector stays within viewport with zero horizontal overflow
    for (const vp of [
      { width: 360, height: 800 },
      { width: 320, height: 568 },
    ]) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(200);
      const tapPoints: Array<[number, number]> = [
        [36, 220],
        [vp.width - 36, 220],
      ];
      for (const [tx, ty] of tapPoints) {
        await dispatchFingerTap(tx, ty, 4, 4);
        await expect(inspector).toBeVisible({ timeout: 10_000 });
        const box = (await inspector.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(vp.width + 0.5);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(vp.height + 0.5);
      }
    }

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
