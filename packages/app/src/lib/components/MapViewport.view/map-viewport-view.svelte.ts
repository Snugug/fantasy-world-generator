// `MapViewportView`.
import type { HtmlInCanvasElement } from '../../map-a11y/feature-detect.js';
import { getLayerForFeature } from '../../map-a11y/model.js';
import { MapViewportViewState1 } from './map-viewport-view-state1.svelte.js';
import { onMount } from 'svelte';

export class MapViewportView extends MapViewportViewState1 {
  constructor() {
    super();
    $effect(() => {
      const currentSummary = this.props.store.summary;
      if (currentSummary !== this.lastSummaryRef) {
        this.lastSummaryRef = currentSummary;
        this.activeLayer = null;
      }
    });

    $effect(() => {
      const pendingId = this.props.store.pendingFocusFeatureId;
      void this.a11yGroups;
      if (!pendingId || !this.navEl) return;
      const btn = this.findFeatureButton(pendingId);
      if (!btn) return;
      this.props.store.consumePendingFocusFeatureId();
      const target = this.featureById.get(pendingId);
      if (target) this.activeLayer = getLayerForFeature(target);
      if (document.activeElement !== btn) {
        this.suppressNextFocusAnnounceId = pendingId;
        btn.focus({ preventScroll: true });
        if (this.suppressNextFocusAnnounceId === pendingId) {
          this.suppressNextFocusAnnounceId = null;
        }
      }
    });

    $effect(() => {
      const focused = this.props.store.focusedFeature;
      const badge = this.focusBadgeEl;
      if (!this.htmlInCanvas) return;
      if (!focused || !badge) {
        this.schedulePaint();
        return;
      }
      this.focusBadgeDirty = true;
      this.schedulePaint();
      let cancelled = false;
      const rafId = requestAnimationFrame(() => {
        if (!cancelled && this.focusBadgeDirty && this.props.store.focusedFeature === focused) {
          this.schedulePaint();
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    });

    $effect(() => {
      void this.a11yGroups;
      void this.navEl;
      this.btnSizeCache = new WeakMap();
      this.navGeometryRevision++;
      if (!this.htmlInCanvas) return;
      this.schedulePaint();
    });

    onMount(() => {
      let unmounted = false;
      const htmlCanvas = this.canvasEl as HtmlInCanvasElement;

      this.syncCanvasSize();

      if (this.htmlInCanvas) {
        htmlCanvas.onpaint = (event) => this.handleCanvasPaint(event);
        this.props.store.setRenderScheduler(() => this.schedulePaint());
      } else {
        void import('../MapA11yFallbackOverlay.svelte').then((mod) => {
          if (!unmounted) this.FallbackOverlay = mod.default;
        });
      }

      const supportsDevicePixelContentBox =
        typeof ResizeObserverEntry !== 'undefined' &&
        'devicePixelContentBoxSize' in ResizeObserverEntry.prototype;
      const resizeObserver =
        typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(([entry]) => {
              if (!entry || !this.canvasEl) return;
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
              const cssW = entry.contentRect.width || this.canvasEl.clientWidth || window.innerWidth;
              const cssH = entry.contentRect.height || this.canvasEl.clientHeight || window.innerHeight;
              this.applyCanvasSize(cssW, cssH, pixelW, pixelH, false);
            })
          : null;
      resizeObserver?.observe(
        this.canvasEl,
        supportsDevicePixelContentBox ? { box: 'device-pixel-content-box' } : undefined,
      );

      // WebGL setup is a main-thread long task, and Chrome starts the world worker only
      // once the main thread is idle, so attach after the worker is running (or 1s).
      let attached = false;
      const attach = () => {
        if (attached) return;
        attached = true;
        this.props.store.attachCanvas(this.canvasEl);
      };
      void this.props.store.workerStarted.then(attach);
      const fallback = setTimeout(attach, 1000);
      const onWindowKeyDown = (e: KeyboardEvent) => {
        if (this.props.store.isGenerating || !this.props.store.summary) return;
        if (
          (e.ctrlKey || e.metaKey) &&
          !e.altKey &&
          !e.shiftKey &&
          e.key.toLowerCase() === 'f'
        ) {
          e.preventDefault();
          this.openFinder();
          return;
        }
        if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || this.finderOpen) {
          return;
        }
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
        this.openFinder();
      };
      const onVisibilityChange = () => {
        if (document.hidden) this.resetPointers();
      };
      window.addEventListener('resize', this.syncCanvasSize);
      window.addEventListener('keydown', onWindowKeyDown);
      window.addEventListener('blur', this.resetPointers);
      document.addEventListener('visibilitychange', onVisibilityChange);
      document.addEventListener('selectionchange', this.onSelectionChange);
      return () => {
        unmounted = true;
        attached = true;
        clearTimeout(fallback);
        resizeObserver?.disconnect();
        window.removeEventListener('resize', this.syncCanvasSize);
        window.removeEventListener('keydown', onWindowKeyDown);
        window.removeEventListener('blur', this.resetPointers);
        document.removeEventListener('visibilitychange', onVisibilityChange);
        document.removeEventListener('selectionchange', this.onSelectionChange);
        if (this.htmlInCanvas) {
          htmlCanvas.onpaint = null;
          this.props.store.setRenderScheduler(null);
        }
      };
    });

    $effect(() => {
      if (!this.props.store.hasAnimatedShader) return;
      let rafId = 0;
      const tick = (nowMs: number) => {
        const r = this.props.store.getRenderer();
        if (r) {
          if (this.htmlInCanvas) {
            this.schedulePaint();
          } else {
            r.renderFrame(nowMs);
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
      return () => cancelAnimationFrame(rafId);
    });
  }
}
