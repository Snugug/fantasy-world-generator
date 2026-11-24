<script lang="ts">
  import type { MapRenderer } from '@fantasy-maps/renderer';
  import { onMount } from 'svelte';
  import {
    supportsHtmlInCanvas,
    type CanvasPaintEventLike,
    type HtmlInCanvasElement,
  } from '../map-a11y/feature-detect.js';
  import {
    buildRealmA11yGroups,
    computeScreenSpaceCanvasTransform,
    indexA11yFeatures,
    STREET_A11Y_MIN_ZOOM,
  } from '../map-a11y/model.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import MapA11yContent from './MapA11yContent.svelte';

  type FallbackComponent = typeof import('./MapA11yFallbackOverlay.svelte').default;

  let { store }: { store: WorldStudioStore } = $props();
  let canvasEl: HTMLCanvasElement;

  const htmlInCanvas = supportsHtmlInCanvas();
  let FallbackOverlay: FallbackComponent | null = $state(null);
  let focusBadgeEl: HTMLElement | null = $state(null);
  let navEl: HTMLElement | null = $state(null);
  let focusBadgeDirty = false;
  let prevFocusBadgeEl: HTMLElement | null = null;

  const activeGeometryEls = new WeakSet<HTMLElement>();
  let warnedGeometrySync = false;

  const activePointers = new Map<number, { x: number; y: number }>();
  const capturedPointers = new Set<number>();
  let isInteracting = $state(false);
  let downClientX = 0;
  let downClientY = 0;
  let maxMoveDist = 0;
  let hadMultiTouch = false;
  let prevPinchMid: { x: number; y: number } | null = null;
  let prevPinchDist = 0;

  const streetA11yEnabled = $derived(store.zoom >= STREET_A11Y_MIN_ZOOM);
  const a11yGroups = $derived(
    buildRealmA11yGroups(
      store.summary,
      store.getCityA11yMap(),
      streetA11yEnabled ? STREET_A11Y_MIN_ZOOM : 0,
    ),
  );
  const featureById = $derived(indexA11yFeatures(a11yGroups));
  const focusedScreenPos = $derived.by((): [number, number] | null => {
    const f = store.focusedFeature;
    if (!f) return null;
    // Touch camera state so Svelte re-evaluates when camera pans/zooms/resizes.
    const _camDeps = [
      store.centerLon,
      store.centerLat,
      store.zoom,
      store.viewportWidth,
      store.viewportHeight,
    ];
    void _camDeps;
    const r = store.getRenderer();
    if (!r) return null;
    return r.camera.lonLatToScreen(f.lon, f.lat);
  });

  function schedulePaint() {
    const r = store.getRenderer();
    if (!r) return;
    if (htmlInCanvas) {
      const htmlCanvas = canvasEl as HtmlInCanvasElement | undefined;
      if (typeof htmlCanvas?.requestPaint === 'function') {
        htmlCanvas.requestPaint();
        return;
      }
    }
    r.renderFrame(performance.now());
  }

  function applyCanvasSize(
    cssW: number,
    cssH: number,
    pixelW: number,
    pixelH: number,
    syncRender: boolean,
  ) {
    if (!canvasEl) return;
    const nextW = Math.max(1, Math.floor(pixelW));
    const nextH = Math.max(1, Math.floor(pixelH));
    if (canvasEl.width !== nextW) canvasEl.width = nextW;
    if (canvasEl.height !== nextH) canvasEl.height = nextH;
    const r = store.getRenderer();
    if (r) {
      r.camera.resize(cssW, cssH);
      store.syncCameraFromRenderer();
      if (syncRender) {
        r.renderFrame(performance.now());
        if (htmlInCanvas) {
          schedulePaint();
        }
      } else {
        schedulePaint();
      }
    }
  }

  function syncCanvasSize() {
    if (!canvasEl) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvasEl.clientWidth || window.innerWidth;
    const h = canvasEl.clientHeight || window.innerHeight;
    applyCanvasSize(w, h, Math.floor(w * dpr), Math.floor(h * dpr), true);
  }

  function updateDrawableGeometry(
    htmlCanvas: HtmlInCanvasElement,
    el: HTMLElement,
    sx: number,
    sy: number,
    fallbackW: number,
    fallbackH: number,
  ) {
    if (typeof htmlCanvas.updateElementGeometry !== 'function') return;
    const w = el.offsetWidth || fallbackW;
    const h = el.offsetHeight || fallbackH;
    const canvasTransform = computeScreenSpaceCanvasTransform(sx, sy, w, h).toDOMMatrix();
    htmlCanvas.updateElementGeometry(el, {
      canvasTransform,
      preserveHitTestOrder: true,
    });
    activeGeometryEls.add(el);
  }

  function clearDrawableGeometry(htmlCanvas: HtmlInCanvasElement, el: HTMLElement) {
    if (!activeGeometryEls.has(el)) return;
    htmlCanvas.clearElementGeometry?.(el);
    activeGeometryEls.delete(el);
  }

  function syncDrawableGeometries(htmlCanvas: HtmlInCanvasElement, renderer: MapRenderer) {
    try {
      const vw = renderer.camera.widthPx;
      const vh = renderer.camera.heightPx;

      if (navEl) {
        for (const btn of navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
          const feature = featureById.get(btn.dataset.mapFeatureId ?? '');
          if (!feature) {
            clearDrawableGeometry(htmlCanvas, btn);
            continue;
          }
          const [sx, sy] = renderer.camera.lonLatToScreen(feature.lon, feature.lat);
          if (
            Number.isFinite(sx) &&
            Number.isFinite(sy) &&
            sx >= -64 &&
            sx <= vw + 64 &&
            sy >= -64 &&
            sy <= vh + 64
          ) {
            updateDrawableGeometry(htmlCanvas, btn, sx, sy, 24, 24);
          } else {
            clearDrawableGeometry(htmlCanvas, btn);
          }
        }
      }

      if (prevFocusBadgeEl && prevFocusBadgeEl !== focusBadgeEl) {
        clearDrawableGeometry(htmlCanvas, prevFocusBadgeEl);
      }
      prevFocusBadgeEl = focusBadgeEl;

      const focused = store.focusedFeature;
      if (focusBadgeEl && focused) {
        const [sx, sy] = renderer.camera.lonLatToScreen(focused.lon, focused.lat);
        updateDrawableGeometry(htmlCanvas, focusBadgeEl, sx, sy, 120, 56);
      } else if (focusBadgeEl) {
        clearDrawableGeometry(htmlCanvas, focusBadgeEl);
      }
    } catch (err) {
      if (!warnedGeometrySync) {
        warnedGeometrySync = true;
        console.warn('[MapViewport] HTML-in-Canvas geometry sync failed:', err);
      }
    }
  }

  function handleCanvasPaint(event: CanvasPaintEventLike) {
    const r = store.getRenderer();
    if (!r) return;

    const focused = store.focusedFeature;
    if (focused && focusBadgeEl) {
      if (focusBadgeDirty || event.changedElements?.includes(focusBadgeEl)) {
        const ok = r.syncHtmlFocusOverlay(focusBadgeEl);
        if (ok) focusBadgeDirty = false;
      }
      const [sx, sy] = r.camera.lonLatToScreen(focused.lon, focused.lat);
      r.setHtmlFocusOverlay({
        screenX: sx,
        screenY: sy,
        cssWidth: focusBadgeEl.offsetWidth || 120,
        cssHeight: focusBadgeEl.offsetHeight || 56,
      });
    } else {
      r.setHtmlFocusOverlay(null);
    }

    r.renderFrame(performance.now());
    store.notifyPaintRendered();
    syncDrawableGeometries(canvasEl as HtmlInCanvasElement, r);
  }

  function onSelectionChange() {
    if (!navEl) return;
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    if (!node) return;
    const el = node instanceof Element ? node : node.parentElement;
    const btn = el?.closest?.('[data-map-feature-id]') as HTMLElement | null;
    if (!btn || !navEl.contains(btn)) return;
    const feature = featureById.get(btn.dataset.mapFeatureId ?? '');
    if (feature && store.focusedFeature?.id !== feature.id) {
      store.focusMapFeature(feature);
    }
  }

  $effect(() => {
    void store.focusedFeature;
    void focusBadgeEl;
    if (!htmlInCanvas) return;
    focusBadgeDirty = true;
    schedulePaint();
  });

  $effect(() => {
    void a11yGroups;
    if (!htmlInCanvas) return;
    schedulePaint();
  });

  onMount(() => {
    let unmounted = false;
    const htmlCanvas = canvasEl as HtmlInCanvasElement;

    syncCanvasSize();

    if (htmlInCanvas) {
      htmlCanvas.onpaint = (event) => handleCanvasPaint(event);
      store.setRenderScheduler(() => schedulePaint());
    } else {
      void import('./MapA11yFallbackOverlay.svelte').then((mod) => {
        if (!unmounted) FallbackOverlay = mod.default;
      });
    }

    const supportsDevicePixelContentBox =
      typeof ResizeObserverEntry !== 'undefined' &&
      'devicePixelContentBoxSize' in ResizeObserverEntry.prototype;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(([entry]) => {
            if (!entry || !canvasEl) return;
            const dpr = window.devicePixelRatio || 1;
            const dpc = (
              entry as ResizeObserverEntry & {
                devicePixelContentBoxSize?: readonly ResizeObserverSize[];
              }
            ).devicePixelContentBoxSize;
            const pixelW =
              dpc && dpc.length > 0 ? dpc[0]!.inlineSize : Math.round(entry.contentRect.width * dpr);
            const pixelH =
              dpc && dpc.length > 0 ? dpc[0]!.blockSize : Math.round(entry.contentRect.height * dpr);
            const cssW = entry.contentRect.width || canvasEl.clientWidth || window.innerWidth;
            const cssH = entry.contentRect.height || canvasEl.clientHeight || window.innerHeight;
            applyCanvasSize(cssW, cssH, pixelW, pixelH, false);
          })
        : null;
    resizeObserver?.observe(
      canvasEl,
      supportsDevicePixelContentBox ? { box: 'device-pixel-content-box' } : undefined,
    );

    // WebGL setup is a main-thread long task, and Chrome starts the world worker only
    // once the main thread is idle, so attach after the worker is running (or 1s).
    let attached = false;
    const attach = () => {
      if (attached) return;
      attached = true;
      store.attachCanvas(canvasEl);
    };
    void store.workerStarted.then(attach);
    const fallback = setTimeout(attach, 1000);
    window.addEventListener('resize', syncCanvasSize);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      unmounted = true;
      attached = true;
      clearTimeout(fallback);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
      document.removeEventListener('selectionchange', onSelectionChange);
      if (htmlInCanvas) {
        htmlCanvas.onpaint = null;
        store.setRenderScheduler(null);
      }
    };
  });

  $effect(() => {
    if (!store.hasAnimatedShader) return;
    let rafId = 0;
    const tick = (nowMs: number) => {
      const r = store.getRenderer();
      if (r) {
        if (htmlInCanvas) {
          schedulePaint();
        } else {
          r.renderFrame(nowMs);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });

  function capturePinchBaseline() {
    const pts = Array.from(activePointers.values());
    if (pts.length >= 2) {
      const p1 = pts[0]!;
      const p2 = pts[1]!;
      prevPinchMid = {
        x: (p1.x + p2.x) * 0.5,
        y: (p1.y + p2.y) * 0.5,
      };
      prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    } else {
      prevPinchMid = null;
      prevPinchDist = 0;
    }
  }

  function onCanvasKeyDown(e: KeyboardEvent) {
    if (e.target !== canvasEl || e.metaKey || e.ctrlKey || e.altKey) return;
    const step = e.shiftKey ? 320 : 120;
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        store.panByKeyboard(0, step, 'north');
        break;
      case 'ArrowDown':
        e.preventDefault();
        store.panByKeyboard(0, -step, 'south');
        break;
      case 'ArrowLeft':
        e.preventDefault();
        store.panByKeyboard(step, 0, 'west');
        break;
      case 'ArrowRight':
        e.preventDefault();
        store.panByKeyboard(-step, 0, 'east');
        break;
      case '+':
      case '=':
        e.preventDefault();
        store.zoomByKeyboard(0.8);
        break;
      case '-':
      case '_':
        e.preventDefault();
        store.zoomByKeyboard(-0.8);
        break;
      case '0':
        e.preventDefault();
        store.resetViewByKeyboard();
        break;
    }
  }

  function onPointerDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      isInteracting = true;
      downClientX = e.clientX;
      downClientY = e.clientY;
      maxMoveDist = 0;
      hadMultiTouch = false;
      prevPinchMid = null;
      prevPinchDist = 0;
    } else if (activePointers.size >= 2) {
      isInteracting = true;
      hadMultiTouch = true;
      capturePinchBaseline();
    }
  }

  function onPointerMove(e: PointerEvent) {
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Hover path (mouse moving with 0 buttons pressed)
    if (!activePointers.has(e.pointerId)) {
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      store.cursorLon = lon;
      store.cursorLat = lat;
      store.inspectAt(lon, lat);
      return;
    }

    const prev = activePointers.get(e.pointerId)!;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 1) {
      const moveFromDown = Math.hypot(e.clientX - downClientX, e.clientY - downClientY);
      if (moveFromDown > maxMoveDist) maxMoveDist = moveFromDown;

      if (moveFromDown > 3 && !capturedPointers.has(e.pointerId)) {
        capturedPointers.add(e.pointerId);
        try {
          canvasEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic events without active pointerId
        }
      }

      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      if (dx !== 0 || dy !== 0) {
        r.camera.panPixels(dx, dy);
        store.onCameraMoved();
        schedulePaint();
      }
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      store.cursorLon = lon;
      store.cursorLat = lat;
      store.inspectAt(lon, lat);
      return;
    }

    if (activePointers.size === 2) {
      hadMultiTouch = true;
      const pts = Array.from(activePointers.values());
      const p1 = pts[0]!;
      const p2 = pts[1]!;
      const midX = (p1.x + p2.x) * 0.5;
      const midY = (p1.y + p2.y) * 0.5;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

      if (prevPinchMid !== null && prevPinchDist > 4 && dist > 4) {
        const dx = midX - prevPinchMid.x;
        const dy = midY - prevPinchMid.y;
        if (dx !== 0 || dy !== 0) {
          r.camera.panPixels(dx, dy);
        }
        const zoomDelta = Math.log2(dist / prevPinchDist);
        if (Math.abs(zoomDelta) > 1e-5) {
          r.camera.zoomAtScreenPoint(zoomDelta, midX - rect.left, midY - rect.top);
        }
        store.onCameraMoved();
        schedulePaint();
      }

      prevPinchMid = { x: midX, y: midY };
      prevPinchDist = dist;
    }
  }

  function releasePointerIfCaptured(pointerId: number) {
    if (!capturedPointers.has(pointerId)) return;
    capturedPointers.delete(pointerId);
    try {
      canvasEl.releasePointerCapture(pointerId);
    } catch {
      // Ignore synthetic events
    }
  }

  function onPointerUp(e: PointerEvent) {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.delete(e.pointerId);
    releasePointerIfCaptured(e.pointerId);

    capturePinchBaseline();

    if (activePointers.size === 0) {
      isInteracting = false;
      const totalDist = Math.max(
        maxMoveDist,
        Math.hypot(e.clientX - downClientX, e.clientY - downClientY),
      );
      const r = store.getRenderer();
      if (r) {
        const rect = canvasEl.getBoundingClientRect();
        const [lon, lat] = r.camera.screenToLonLat(e.clientX - rect.left, e.clientY - rect.top);
        if (!hadMultiTouch && totalDist < 6) {
          if (e.target === canvasEl) {
            store.clearFocusedFeature();
            store.centerAndBookmarkAt(lon, lat);
          }
        } else {
          store.cursorLon = lon;
          store.cursorLat = lat;
          store.inspectAt(lon, lat);
        }
      }
    }
  }

  function onPointerCancel(e: PointerEvent) {
    activePointers.delete(e.pointerId);
    releasePointerIfCaptured(e.pointerId);
    capturePinchBaseline();
    if (activePointers.size === 0) {
      isInteracting = false;
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const delta = -e.deltaY * 0.0022;
    r.camera.zoomAtScreenPoint(delta, sx, sy);
    store.onCameraMoved();
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    store.cursorLon = lon;
    store.cursorLat = lat;
    store.inspectAt(lon, lat);
    schedulePaint();
  }
</script>

<div class="map-viewport-shell">
  <a
    href="#studio-controls-start"
    class="map-skip-link visually-hidden"
    data-testid="map-skip-link"
  >
    Skip map locations to studio controls
  </a>
  <canvas
    bind:this={canvasEl}
    class="map-canvas"
    data-testid="map-canvas"
    tabindex="0"
    content={htmlInCanvas ? 'drawable' : undefined}
    aria-label="Interactive fantasy world map"
    aria-describedby="map-keyboard-help"
    data-center-lon={store.centerLon.toFixed(4)}
    data-center-lat={store.centerLat.toFixed(4)}
    data-zoom={store.zoom.toFixed(3)}
    data-pending-tiles={store.pendingTileCount}
    data-capital-screen-x={store.inspectableCapitalScreen
      ? store.inspectableCapitalScreen[0].toFixed(2)
      : undefined}
    data-capital-screen-y={store.inspectableCapitalScreen
      ? store.inspectableCapitalScreen[1].toFixed(2)
      : undefined}
    onkeydown={onCanvasKeyDown}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onwheel={onWheel}
    style:cursor={isInteracting ? 'grabbing' : 'grab'}
  >
    {#if htmlInCanvas}
      <MapA11yContent
        groups={a11yGroups}
        focusedFeature={store.focusedFeature}
        htmlInCanvas={true}
        onFocusFeature={(f) => store.focusMapFeature(f)}
        onActivateFeature={(f) => store.activateMapFeature(f)}
        onBadgeElChange={(el) => (focusBadgeEl = el)}
        onNavElChange={(el) => (navEl = el)}
      />
    {/if}
  </canvas>

  {#if !htmlInCanvas && FallbackOverlay}
    <FallbackOverlay
      groups={a11yGroups}
      focusedFeature={store.focusedFeature}
      {focusedScreenPos}
      onFocusFeature={(f) => store.focusMapFeature(f)}
      onActivateFeature={(f) => store.activateMapFeature(f)}
      onNavElChange={(el) => (navEl = el)}
    />
  {/if}

  <p id="map-keyboard-help" class="visually-hidden">
    Use arrow keys to pan, plus and minus to zoom, 0 to reset view, or Tab to navigate realms and cities.
  </p>
  <div
    class="visually-hidden"
    role="status"
    aria-live="polite"
    aria-atomic="true"
    data-testid="map-live-region"
  >
    {store.liveAnnouncement}
  </div>
</div>

<style>
  .map-viewport-shell {
    position: relative;
    width: 100%;
    height: 100%;
  }

  .map-canvas {
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
    user-select: none;
    -webkit-user-select: none;
  }

  .map-canvas:focus-visible {
    outline: 2px solid var(--accent-brass);
    outline-offset: -3px;
  }

  .map-skip-link:focus,
  .map-skip-link:focus-visible {
    position: fixed;
    top: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 60;
    padding: 0.5rem 1rem;
    border-radius: 4px;
    border: 2px solid var(--accent-brass);
    background: var(--panel-elevated);
    color: var(--text-primary);
    font-size: 0.75rem;
    font-weight: 600;
    text-decoration: none;
    pointer-events: auto;
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.55);
  }
</style>
