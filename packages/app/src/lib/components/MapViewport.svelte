<script lang="ts">
  import type { MapRenderer } from '@fantasy-maps/renderer';
  import { onMount, tick } from 'svelte';
  import {
    supportsHtmlInCanvas,
    type CanvasPaintEventLike,
    type HtmlInCanvasElement,
  } from '../map-a11y/feature-detect.js';
  import {
    buildRealmA11yGroups,
    buildVisibleTreeNodes,
    computeScreenSpaceCanvasTransform,
    findAdjacentRealmNode,
    findNextTypeAheadNode,
    indexA11yFeatures,
    STREET_A11Y_MIN_ZOOM,
    type MapA11yFeature,
  } from '../map-a11y/model.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import MapA11yContent from './MapA11yContent.svelte';
  import MapLocationFinder from './MapLocationFinder.svelte';

  type FallbackComponent = typeof import('./MapA11yFallbackOverlay.svelte').default;

  let { store }: { store: WorldStudioStore } = $props();
  let canvasEl: HTMLCanvasElement;

  const htmlInCanvas = supportsHtmlInCanvas();
  let FallbackOverlay: FallbackComponent | null = $state(null);
  let focusBadgeEl: HTMLElement | null = $state(null);
  let navEl: HTMLElement | null = $state(null);
  let hudEl: HTMLElement | null = $state(null);
  let finderOpen = $state(false);
  let finderReturnFocusEl: HTMLElement | null = null;
  let lastMatchedSelectionKey = '';
  let suppressNextFocusAnnounceId: string | null = null;
  let suppressNextFocusFromSelectionId: string | null = null;
  let focusBadgeDirty = false;
  let prevFocusBadgeEl: HTMLElement | null = null;
  let collapsedRealmIds = $state<Set<string>>(new Set());
  let rovingTreeItemId = $state<string | null>(null);

  const activeGeometryEls = new WeakSet<HTMLElement>();
  let warnedGeometrySync = false;
  let navGeometryRevision = 0;
  let lastNavGeometryKey = '';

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
      store.activeStreetSettlementId,
    ),
  );
  const visibleTreeNodes = $derived(buildVisibleTreeNodes(a11yGroups, collapsedRealmIds));
  const activeTreeItemId = $derived.by(() => {
    if (rovingTreeItemId && visibleTreeNodes.some((n) => n.feature.id === rovingTreeItemId)) {
      return rovingTreeItemId;
    }
    return visibleTreeNodes[0]?.feature.id ?? null;
  });
  const canStepBack = $derived(
    store.viewReturnStack.length > 0 || store.activeStreetSettlementId !== null,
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
        const navKey = `${renderer.camera.centerLon.toFixed(6)}|${renderer.camera.centerLat.toFixed(6)}|${renderer.camera.zoom.toFixed(5)}|${vw}|${vh}|${navGeometryRevision}`;
        if (navKey !== lastNavGeometryKey) {
          lastNavGeometryKey = navKey;
          for (const btn of navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
            if (btn.closest('[hidden]')) {
              clearDrawableGeometry(htmlCanvas, btn);
              continue;
            }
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

  function findFeatureButton(featureId: string | null): HTMLElement | null {
    if (!navEl || !featureId) return null;
    for (const el of navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
      if (el.dataset.mapFeatureId === featureId) return el;
    }
    return null;
  }

  function parentRealmIdForFeature(feature: MapA11yFeature): string | null {
    if (feature.kind === 'city') {
      return feature.polityId !== null ? `realm-${feature.polityId}` : null;
    }
    if (feature.kind === 'ward' || feature.kind === 'landmark') {
      const city = featureById.get(`city-${feature.settlementId}`);
      if (city && city.kind === 'city' && city.polityId !== null) {
        return `realm-${city.polityId}`;
      }
    }
    return null;
  }

  function expandRealmIfCollapsed(realmId: string | null): boolean {
    if (!realmId || !collapsedRealmIds.has(realmId)) return false;
    const next = new Set(collapsedRealmIds);
    next.delete(realmId);
    collapsedRealmIds = next;
    return true;
  }

  function collapseRealmById(realmId: string): boolean {
    if (collapsedRealmIds.has(realmId)) return false;
    const next = new Set(collapsedRealmIds);
    next.add(realmId);
    collapsedRealmIds = next;
    return true;
  }

  function focusTreeItemById(featureId: string | null) {
    if (!featureId) return;
    const btn = findFeatureButton(featureId);
    if (!btn) return;
    rovingTreeItemId = featureId;
    if (document.activeElement !== btn) {
      btn.focus({ preventScroll: true });
    }
  }

  function onRealmBeforeMatch(realmId: string) {
    expandRealmIfCollapsed(realmId);
  }

  function onFocusFeature(feature: MapA11yFeature) {
    rovingTreeItemId = feature.id;
    if (store.consumeSuppressFocusCenter(feature.id)) {
      store.focusedFeature = feature;
      schedulePaint();
      return;
    }
    if (suppressNextFocusFromSelectionId === feature.id) {
      suppressNextFocusFromSelectionId = null;
      return;
    }
    if (suppressNextFocusAnnounceId === feature.id) {
      suppressNextFocusAnnounceId = null;
      store.focusMapFeature(feature, { announce: false });
      return;
    }
    store.focusMapFeature(feature);
  }

  function focusRestoredTarget(featureId: string | null) {
    let expandedParent = false;
    if (featureId) {
      const targetFeature = featureById.get(featureId);
      if (targetFeature) {
        expandedParent = expandRealmIfCollapsed(parentRealmIdForFeature(targetFeature));
      }
      rovingTreeItemId = featureId;
    }
    const applyFocus = () => {
      const btn = findFeatureButton(featureId);
      if (btn) {
        if (document.activeElement === btn) {
          store.consumeSuppressFocusCenter(featureId!);
          const feature = featureById.get(featureId!);
          if (feature) store.focusedFeature = feature;
          schedulePaint();
        } else {
          btn.focus({ preventScroll: true });
          store.consumeSuppressFocusCenter('');
        }
      } else {
        store.consumeSuppressFocusCenter('');
        canvasEl?.focus({ preventScroll: true });
      }
    };
    if (expandedParent) {
      void tick().then(applyFocus);
    } else {
      applyFocus();
    }
  }

  function handleStepBack() {
    lastMatchedSelectionKey = '';
    const res = store.stepBackFromMapView();
    if (res) {
      focusRestoredTarget(res.focusFeatureId);
    }
  }

  function openFinder() {
    finderReturnFocusEl =
      document.activeElement instanceof HTMLElement ? document.activeElement : canvasEl;
    finderOpen = true;
  }

  function closeFinder(restoreFocus = true) {
    finderOpen = false;
    if (restoreFocus) {
      const target =
        finderReturnFocusEl && finderReturnFocusEl.isConnected ? finderReturnFocusEl : canvasEl;
      finderReturnFocusEl = null;
      target?.focus({ preventScroll: true });
    } else {
      finderReturnFocusEl = null;
    }
  }

  function onFinderSelect(feature: MapA11yFeature) {
    closeFinder(false);
    lastMatchedSelectionKey = '';
    const wasCollapsed = expandRealmIfCollapsed(parentRealmIdForFeature(feature));
    rovingTreeItemId = feature.id;
    if (wasCollapsed) {
      store.focusMapFeature(feature);
      void tick().then(() => {
        const btn = findFeatureButton(feature.id);
        if (btn && document.activeElement !== btn) {
          suppressNextFocusFromSelectionId = feature.id;
          btn.focus({ preventScroll: true });
          if (suppressNextFocusFromSelectionId === feature.id) {
            suppressNextFocusFromSelectionId = null;
          }
        }
      });
      return;
    }
    const btn = findFeatureButton(feature.id);
    if (btn) {
      if (document.activeElement === btn) {
        store.focusMapFeature(feature);
      } else {
        btn.focus({ preventScroll: true });
      }
    } else {
      store.focusMapFeature(feature);
      canvasEl?.focus({ preventScroll: true });
    }
  }

  function onSelectionChange() {
    if (!navEl) return;
    const sel = document.getSelection();
    const node = sel?.anchorNode;
    if (!sel || !node || sel.isCollapsed || !sel.toString().trim()) {
      lastMatchedSelectionKey = '';
      return;
    }
    const el = node instanceof Element ? node : node.parentElement;
    const btn = el?.closest?.('[data-map-feature-id]') as HTMLElement | null;
    if (!btn || !navEl.contains(btn)) {
      lastMatchedSelectionKey = '';
      return;
    }
    const feature = featureById.get(btn.dataset.mapFeatureId ?? '');
    if (!feature) return;
    const selKey = `${feature.id}|${sel.toString()}|${sel.anchorOffset}|${sel.focusOffset}`;
    if (selKey === lastMatchedSelectionKey) return;
    lastMatchedSelectionKey = selKey;
    const wasCollapsed = expandRealmIfCollapsed(parentRealmIdForFeature(feature));
    rovingTreeItemId = feature.id;
    store.focusMapFeature(feature);
    const focusMatchedButton = () => {
      const liveBtn = findFeatureButton(feature.id) ?? btn;
      if (document.activeElement !== liveBtn && !liveBtn.closest('[hidden]')) {
        suppressNextFocusFromSelectionId = feature.id;
        liveBtn.focus({ preventScroll: true });
        if (suppressNextFocusFromSelectionId === feature.id) {
          suppressNextFocusFromSelectionId = null;
        }
      }
    };
    if (wasCollapsed && btn.closest('[hidden]')) {
      void tick().then(focusMatchedButton);
    } else {
      focusMatchedButton();
    }
  }

  function onTreeKeyDown(e: KeyboardEvent, feature: MapA11yFeature) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const idx = visibleTreeNodes.findIndex((n) => n.feature.id === feature.id);
    if (idx === -1) return;
    const currentNode = visibleTreeNodes[idx]!;
    const len = visibleTreeNodes.length;

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        e.stopPropagation();
        const nextNode = visibleTreeNodes[Math.min(len - 1, idx + 1)];
        if (nextNode && nextNode.feature.id !== feature.id) {
          focusTreeItemById(nextNode.feature.id);
        }
        return;
      }
      case 'ArrowUp': {
        e.preventDefault();
        e.stopPropagation();
        const prevNode = visibleTreeNodes[Math.max(0, idx - 1)];
        if (prevNode && prevNode.feature.id !== feature.id) {
          focusTreeItemById(prevNode.feature.id);
        }
        return;
      }
      case 'Home': {
        e.preventDefault();
        e.stopPropagation();
        const first = visibleTreeNodes[0];
        if (first) focusTreeItemById(first.feature.id);
        return;
      }
      case 'End': {
        e.preventDefault();
        e.stopPropagation();
        const last = visibleTreeNodes[len - 1];
        if (last) focusTreeItemById(last.feature.id);
        return;
      }
      case 'PageDown': {
        e.preventDefault();
        e.stopPropagation();
        const nextRealm = findAdjacentRealmNode(visibleTreeNodes, feature.id, 1);
        if (nextRealm) focusTreeItemById(nextRealm.feature.id);
        return;
      }
      case 'PageUp': {
        e.preventDefault();
        e.stopPropagation();
        const prevRealm = findAdjacentRealmNode(visibleTreeNodes, feature.id, -1);
        if (prevRealm) focusTreeItemById(prevRealm.feature.id);
        return;
      }
      case 'ArrowRight': {
        e.preventDefault();
        e.stopPropagation();
        if (feature.kind === 'realm') {
          if (!currentNode.isExpandable) return;
          if (!currentNode.isExpanded) {
            expandRealmIfCollapsed(feature.id);
            store.liveAnnouncement = `Expanded ${feature.name}, ${feature.settlementCount} settlements.`;
          } else {
            const firstChild = visibleTreeNodes[idx + 1];
            if (firstChild && firstChild.parentId === feature.id) {
              focusTreeItemById(firstChild.feature.id);
            }
          }
          return;
        }
        if (feature.kind === 'city') {
          const firstChild = visibleTreeNodes[idx + 1];
          if (currentNode.isExpanded && firstChild && firstChild.parentId === feature.id) {
            focusTreeItemById(firstChild.feature.id);
          } else {
            store.activateMapFeature(feature);
          }
          return;
        }
        store.activateMapFeature(feature);
        return;
      }
      case 'ArrowLeft': {
        e.preventDefault();
        e.stopPropagation();
        if (feature.kind === 'ward' || feature.kind === 'landmark') {
          if (store.viewReturnStack.at(-1)?.kind === 'city') {
            handleStepBack();
          } else if (currentNode.parentId) {
            focusTreeItemById(currentNode.parentId);
          }
          return;
        }
        if (feature.kind === 'city') {
          if (store.activeStreetSettlementId === feature.settlementId) {
            handleStepBack();
          } else if (currentNode.parentId) {
            focusTreeItemById(currentNode.parentId);
          }
          return;
        }
        if (currentNode.isExpandable && currentNode.isExpanded) {
          collapseRealmById(feature.id);
          store.liveAnnouncement = `Collapsed ${feature.name}.`;
        }
        return;
      }
    }

    if (e.key.length === 1 && /^[a-z]$/i.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const match = findNextTypeAheadNode(visibleTreeNodes, feature.id, e.key);
      if (match) focusTreeItemById(match.feature.id);
    }
  }

  let lastSummaryRef: typeof store.summary = null;
  $effect(() => {
    const currentSummary = store.summary;
    if (currentSummary !== lastSummaryRef) {
      lastSummaryRef = currentSummary;
      collapsedRealmIds = new Set();
      rovingTreeItemId = null;
    }
  });

  $effect(() => {
    const pendingId = store.pendingFocusFeatureId;
    void a11yGroups;
    void collapsedRealmIds;
    if (!pendingId || !navEl) return;
    const targetFeature = featureById.get(pendingId);
    if (targetFeature && expandRealmIfCollapsed(parentRealmIdForFeature(targetFeature))) {
      return;
    }
    const btn = findFeatureButton(pendingId);
    if (!btn || btn.closest('[hidden]')) return;
    store.consumePendingFocusFeatureId();
    rovingTreeItemId = pendingId;
    if (document.activeElement !== btn) {
      suppressNextFocusAnnounceId = pendingId;
      btn.focus({ preventScroll: true });
      if (suppressNextFocusAnnounceId === pendingId) {
        suppressNextFocusAnnounceId = null;
      }
    }
  });

  $effect(() => {
    void store.focusedFeature;
    void focusBadgeEl;
    if (!htmlInCanvas) return;
    focusBadgeDirty = true;
    schedulePaint();
  });

  $effect(() => {
    void a11yGroups;
    void collapsedRealmIds;
    void navEl;
    navGeometryRevision++;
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

  function onViewportKeyDown(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable ||
      target.closest('[data-testid="map-location-finder"]')
    ) {
      return;
    }
    const insideMap =
      target === canvasEl ||
      Boolean(navEl?.contains(target)) ||
      Boolean(hudEl?.contains(target));
    if (!insideMap) return;

    const step = e.shiftKey ? 320 : 120;
    switch (e.key) {
      case 'ArrowUp':
        if (target !== canvasEl) return;
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.panByKeyboard(0, step, 'north');
        break;
      case 'ArrowDown':
        if (target !== canvasEl) return;
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.panByKeyboard(0, -step, 'south');
        break;
      case 'ArrowLeft':
        if (target !== canvasEl) return;
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.panByKeyboard(step, 0, 'west');
        break;
      case 'ArrowRight':
        if (target !== canvasEl) return;
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.panByKeyboard(-step, 0, 'east');
        break;
      case '+':
      case '=':
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.zoomByKeyboard(0.8);
        break;
      case '-':
      case '_':
        e.preventDefault();
        lastMatchedSelectionKey = '';
        store.zoomByKeyboard(-0.8);
        break;
      case '0': {
        e.preventDefault();
        lastMatchedSelectionKey = '';
        const focusedBeforeReset = store.focusedFeature;
        store.resetViewByKeyboard();
        if (
          target !== canvasEl &&
          navEl?.contains(target) &&
          (target.dataset.mapFeatureKind === 'ward' ||
            target.dataset.mapFeatureKind === 'landmark')
        ) {
          if (
            focusedBeforeReset &&
            (focusedBeforeReset.kind === 'ward' || focusedBeforeReset.kind === 'landmark')
          ) {
            rovingTreeItemId = `city-${focusedBeforeReset.settlementId}`;
          }
          canvasEl?.focus({ preventScroll: true });
        }
        break;
      }
      case 'Escape': {
        const res = store.stepBackFromMapView();
        if (res) {
          e.preventDefault();
          lastMatchedSelectionKey = '';
          focusRestoredTarget(res.focusFeatureId);
        }
        break;
      }
      case '/':
        e.preventDefault();
        openFinder();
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
        lastMatchedSelectionKey = '';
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
    lastMatchedSelectionKey = '';
    r.camera.zoomAtScreenPoint(delta, sx, sy);
    store.onCameraMoved();
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    store.cursorLon = lon;
    store.cursorLat = lat;
    store.inspectAt(lon, lat);
    schedulePaint();
  }
</script>

<!-- Delegates map keyboard shortcuts from child canvas, accessible feature buttons, and HUD controls. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="map-viewport-shell" onkeydown={onViewportKeyDown}>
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
        {activeTreeItemId}
        {collapsedRealmIds}
        htmlInCanvas={true}
        {onFocusFeature}
        onActivateFeature={(f) => store.activateMapFeature(f)}
        {onTreeKeyDown}
        {onRealmBeforeMatch}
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
      {activeTreeItemId}
      {collapsedRealmIds}
      {onFocusFeature}
      onActivateFeature={(f) => store.activateMapFeature(f)}
      {onTreeKeyDown}
      {onRealmBeforeMatch}
      onNavElChange={(el) => (navEl = el)}
    />
  {/if}

  <div
    bind:this={hudEl}
    class="map-nav-hud studio-panel"
    data-testid="map-nav-hud"
    role="group"
    aria-label="Map navigation"
  >
    {#if canStepBack}
      <button
        type="button"
        class="hud-btn hud-back-btn"
        data-testid="map-back-button"
        title="Return to previous map view (Escape)"
        onclick={handleStepBack}
      >
        <span aria-hidden="true">←</span>
        <span>Back</span>
        <span class="hud-kbd">(Esc)</span>
      </button>
      <span class="hud-divider" aria-hidden="true"></span>
    {/if}

    <button
      type="button"
      class="hud-btn"
      data-testid="map-find-button"
      aria-expanded={finderOpen}
      aria-controls={finderOpen ? 'map-location-finder-dialog' : undefined}
      title="Find location (/)"
      onclick={() => (finderOpen ? closeFinder(true) : openFinder())}
    >
      <span>Find</span>
      <span class="hud-kbd">(/)</span>
    </button>

    <span class="hud-divider" aria-hidden="true"></span>

    <button
      type="button"
      class="hud-btn hud-icon-btn"
      data-testid="map-zoom-in"
      aria-label="Zoom in (+)"
      title="Zoom in (+)"
      onclick={() => {
        lastMatchedSelectionKey = '';
        store.zoomByKeyboard(0.8);
      }}
    >
      +
    </button>

    <button
      type="button"
      class="hud-btn hud-icon-btn"
      data-testid="map-zoom-out"
      aria-label="Zoom out (-)"
      title="Zoom out (-)"
      onclick={() => {
        lastMatchedSelectionKey = '';
        store.zoomByKeyboard(-0.8);
      }}
    >
      −
    </button>

    <button
      type="button"
      class="hud-btn"
      data-testid="map-reset-view"
      aria-label="Reset map view (0)"
      title="Reset view to full world (0)"
      onclick={() => {
        lastMatchedSelectionKey = '';
        store.resetViewByKeyboard();
      }}
    >
      Reset
    </button>
  </div>

  {#if finderOpen}
    <MapLocationFinder
      groups={a11yGroups}
      onPreviewFeature={(f) => store.focusMapFeature(f, { announce: false })}
      onSelectFeature={onFinderSelect}
      onClose={() => closeFinder(true)}
    />
  {/if}

  <p id="map-keyboard-help" class="visually-hidden">
    Use arrow keys to pan, plus and minus to zoom, 0 to reset view, slash to find a location, Escape to zoom back out, or Tab to enter the map locations tree.
  </p>
  <p id="map-tree-help" class="visually-hidden">
    Use Up and Down arrows to move through locations, Left and Right arrows to collapse, expand, or drill into settlements, Page Up and Page Down to jump between realms, Home and End to jump to first or last, letters for type-ahead, Enter or Space to zoom in, Escape to zoom back out, plus and minus to zoom, or slash to search.
  </p>
  <div
    class="visually-hidden map-live-region"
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

  .map-live-region,
  #map-keyboard-help,
  #map-tree-help {
    user-select: none;
    -webkit-user-select: none;
  }

  .map-nav-hud {
    position: absolute;
    top: 0.75rem;
    left: 50%;
    transform: translateX(-50%);
    z-index: 22;
    max-width: calc(100% - 7rem);
    padding: 0.25rem;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    pointer-events: auto;
    border-color: var(--border-strong);
  }

  .hud-btn {
    min-width: 1.5rem;
    min-height: 1.5rem;
    padding: 0.25rem 0.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    background: transparent;
    color: var(--text-primary);
    border: 1px solid transparent;
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }

  .hud-btn:hover {
    background: var(--panel-elevated);
    border-color: var(--border-strong);
    color: var(--accent-brass);
  }

  .hud-back-btn {
    color: var(--accent-brass);
  }

  .hud-icon-btn {
    padding: 0.25rem;
    font-family: var(--font-mono);
    font-size: 0.75rem;
  }

  .hud-kbd {
    color: var(--text-muted);
    font-family: var(--font-mono);
    font-size: 0.75rem;
    font-weight: 400;
  }

  .hud-divider {
    width: 0;
    height: 1rem;
    border-left: 1px solid var(--border-subtle);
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
