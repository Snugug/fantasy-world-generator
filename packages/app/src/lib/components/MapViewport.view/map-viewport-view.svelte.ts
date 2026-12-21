// `MapViewportView`.
import type { HtmlInCanvasElement } from '../../map-a11y/feature-detect.js';
import { getLayerForFeature } from '../../map-a11y/model.js';
import { MapViewportViewState1 } from './map-viewport-view-state1.svelte.js';
import { onMount } from 'svelte';

function observeCanvasResize(view: MapViewportView): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null;
  const supportsDevicePixelContentBox =
    typeof ResizeObserverEntry !== 'undefined' &&
    'devicePixelContentBoxSize' in ResizeObserverEntry.prototype;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry || !view.canvasEl) return;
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
    const cssW = entry.contentRect.width || view.canvasEl.clientWidth || window.innerWidth;
    const cssH = entry.contentRect.height || view.canvasEl.clientHeight || window.innerHeight;
    view.applyCanvasSize(cssW, cssH, pixelW, pixelH, false);
  });
  observer.observe(
    view.canvasEl,
    supportsDevicePixelContentBox ? { box: 'device-pixel-content-box' } : undefined,
  );
  return observer;
}

function handleWindowFinderKeyDown(view: MapViewportView, e: KeyboardEvent): void {
  if (view.props.store.isGenerating || !view.props.store.summary) return;
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    view.openFinder();
    return;
  }
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || view.finderOpen) return;
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }
  e.preventDefault();
  view.openFinder();
}

function registerFocusEffects(view: MapViewportView): void {
  $effect(() => {
    const currentSummary = view.props.store.summary;
    if (currentSummary !== view.lastSummaryRef) {
      view.lastSummaryRef = currentSummary;
      view.activeLayer = null;
    }
  });

  $effect(() => {
    const pendingId = view.props.store.pendingFocusFeatureId;
    void view.a11yGroups;
    if (!pendingId || !view.navEl) return;
    const btn = view.findFeatureButton(pendingId);
    if (!btn) return;
    view.props.store.consumePendingFocusFeatureId();
    const target = view.featureById.get(pendingId);
    if (target) view.activeLayer = getLayerForFeature(target);
    if (document.activeElement !== btn) {
      view.suppressNextFocusAnnounceId = pendingId;
      btn.focus({ preventScroll: true });
      if (view.suppressNextFocusAnnounceId === pendingId) {
        view.suppressNextFocusAnnounceId = null;
      }
    }
  });
}

function registerRenderEffects(view: MapViewportView): void {
  $effect(() => {
    const focused = view.props.store.focusedFeature;
    const badge = view.focusBadgeEl;
    if (!view.htmlInCanvas) return;
    if (!focused || !badge) {
      view.schedulePaint();
      return;
    }
    view.focusBadgeDirty = true;
    view.schedulePaint();
    let cancelled = false;
    const rafId = requestAnimationFrame(() => {
      if (!cancelled && view.focusBadgeDirty && view.props.store.focusedFeature === focused) {
        view.schedulePaint();
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  });

  $effect(() => {
    void view.a11yGroups;
    void view.navEl;
    view.btnSizeCache = new WeakMap();
    view.navGeometryRevision++;
    if (!view.htmlInCanvas) return;
    view.schedulePaint();
  });

  $effect(() => {
    if (view.props.store.progress !== null || !view.htmlInCanvas || !view.canvasEl) return;
    const r = view.props.store.getRenderer();
    if (!r) return;
    view.syncDrawableGeometries(view.canvasEl as HtmlInCanvasElement, r);
    view.schedulePaint();
  });

  $effect(() => {
    if (!view.props.store.hasAnimatedShader) return;
    let rafId = 0;
    const tick = (nowMs: number) => {
      const r = view.props.store.getRenderer();
      if (r) {
        if (view.htmlInCanvas) view.schedulePaint();
        else r.renderFrame(nowMs);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  });
}

function mountViewport(view: MapViewportView): () => void {
  let unmounted = false;
  const htmlCanvas = view.canvasEl as HtmlInCanvasElement;
  view.syncCanvasSize();

  if (view.htmlInCanvas) {
    htmlCanvas.onpaint = (event) => view.handleCanvasPaint(event);
    view.props.store.setRenderScheduler(() => view.schedulePaint());
  } else {
    void import('../MapA11yFallbackOverlay.svelte').then((mod) => {
      if (!unmounted) view.FallbackOverlay = mod.default;
    });
  }

  const resizeObserver = observeCanvasResize(view);
  // WebGL setup is a main-thread long task, and Chrome starts the world worker only
  // once the main thread is idle, so attach after the worker is running (or 1s).
  let attached = false;
  const attach = () => {
    if (attached) return;
    attached = true;
    view.canvasAttached = true;
    if (view.htmlInCanvas && view.renderCanvasEl) {
      view.props.store.attachCanvas(view.renderCanvasEl, view.canvasEl);
    } else {
      view.props.store.attachCanvas(view.canvasEl, null);
    }
  };
  void view.props.store.workerStarted.then(attach);
  const fallback = setTimeout(attach, 1000);
  const onWindowKeyDown = (e: KeyboardEvent) => handleWindowFinderKeyDown(view, e);
  const onVisibilityChange = () => {
    if (document.hidden) view.resetPointers();
  };
  window.addEventListener('resize', view.syncCanvasSize);
  window.addEventListener('keydown', onWindowKeyDown);
  window.addEventListener('blur', view.resetPointers);
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('selectionchange', view.onSelectionChange);
  return () => {
    unmounted = true;
    attached = true;
    clearTimeout(fallback);
    resizeObserver?.disconnect();
    window.removeEventListener('resize', view.syncCanvasSize);
    window.removeEventListener('keydown', onWindowKeyDown);
    window.removeEventListener('blur', view.resetPointers);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('selectionchange', view.onSelectionChange);
    if (view.htmlInCanvas) {
      htmlCanvas.onpaint = null;
      view.props.store.setRenderScheduler(null);
    }
  };
}

export class MapViewportView extends MapViewportViewState1 {
  constructor() {
    super();
    registerFocusEffects(this);
    registerRenderEffects(this);
    onMount(() => mountViewport(this));
  }
}
