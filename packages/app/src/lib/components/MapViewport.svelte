<script lang="ts">
  import type { Volcano } from '@fantasy-maps/core';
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
    getLayerFeatures,
    getLayerForFeature,
    indexA11yFeatures,
    STREET_A11Y_MIN_ZOOM,
    type MapA11yFeature,
    type MapNavLayer,
  } from '../map-a11y/model.js';
  import type { NaturalLandmarkSummary } from '../../worker/protocol.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import MapA11yContent from './MapA11yContent.svelte';
  import MapLocationFinder from './MapLocationFinder.svelte';
  import MapInspector from './MapInspector.svelte';
  import { mapLabelBox } from '../map-label-box.js';
  import { isOverlayChecked } from '../studioHelpers.js';

  type FallbackComponent = typeof import('./MapA11yFallbackOverlay.svelte').default;

  let { store }: { store: WorldStudioStore } = $props();
  let shellEl: HTMLDivElement;
  let canvasEl: HTMLCanvasElement;

  const htmlInCanvas = supportsHtmlInCanvas();
  let FallbackOverlay: FallbackComponent | null = $state(null);
  let focusBadgeEl: HTMLElement | null = $state(null);
  let navEl: HTMLElement | null = $state(null);
  let finderOpen = $state(false);
  let finderFocusSeq = $state(0);
  let finderReturnFocusEl: HTMLElement | null = null;
  let finderPreLayer: MapNavLayer | null = null;
  let finderPreFeature: MapA11yFeature | null = null;
  let finderPreCamera: { lon: number; lat: number; zoom: number } | null = null;
  let finderDidPreview = false;
  let lastMatchedSelectionKey = '';
  let suppressNextFocusAnnounceId: string | null = null;
  let suppressNextFocusFromSelectionId: string | null = null;
  let focusBadgeDirty = false;
  let prevFocusBadgeEl: HTMLElement | null = null;
  let activeLayer = $state<MapNavLayer | null>(null);

  const activeGeometryEls = new WeakSet<HTMLElement>();
  let btnSizeCache = new WeakMap<HTMLElement, { w: number; h: number }>();
  let warnedGeometrySync = false;
  let navGeometryRevision = 0;
  let lastNavGeometryKey = '';

  const activePointers = new Map<number, { x: number; y: number }>();
  const capturedPointers = new Set<number>();
  let isInteracting = $state(false);
  let hoveredLabel = $state<MapA11yFeature | null>(null);
  let hoveredNaturalLandmarkId = $state<string | null>(null);
  let hoveredVolcanoId = $state<number | null>(null);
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
  const featureById = $derived(indexA11yFeatures(a11yGroups));
  const cameraKey = $derived(
    `${store.centerLon.toFixed(5)}|${store.centerLat.toFixed(5)}|${store.zoom.toFixed(4)}|${store.viewportWidth}|${store.viewportHeight}`,
  );

  /**
   * The frame round the focused realm, ward or landmark: the size of its name as the map draws it,
   * and whether the map is drawing that name now (its labels switched on, at a zoom that shows them).
   * Where it is not, the frame carries the name itself.
   */
  const focusFrame = $derived.by((): { width: number; height: number; labelDrawn: boolean } | null => {
    const f = store.focusedFeature;
    const atlas = store.summary?.glyphAtlas;
    if (!f || f.kind === 'city' || f.kind === 'rural-site' || !atlas) return null;
    const zoom = store.zoom;
    const labelDrawn =
      f.kind === 'realm'
        ? isOverlayChecked(store.activeStyle, 'country-labels')
        : isOverlayChecked(store.activeStyle, 'city-labels') && zoom >= (f.kind === 'ward' ? 14.0 : 15.0);
    return { ...mapLabelBox(f.name, f.kind, zoom, atlas), labelDrawn };
  });

  function projectFeature(lon: number, lat: number): [number, number] | null {
    const r = store.getRenderer();
    if (!r) return null;
    return r.camera.lonLatToScreen(lon, lat);
  }

  const focusedScreenPos = $derived.by((): [number, number] | null => {
    const f = store.focusedFeature;
    if (!f) return null;
    void cameraKey;
    return projectFeature(f.lon, f.lat);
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

  function getBadgeAnchorY(el: HTMLElement, fallbackH: number): number {
    const reticle = el.querySelector<HTMLElement>('.focus-reticle');
    if (reticle) {
      return reticle.offsetTop + reticle.offsetHeight * 0.5;
    }
    return (el.offsetHeight || fallbackH) * 0.5;
  }

  function updateDrawableGeometry(
    htmlCanvas: HtmlInCanvasElement,
    el: HTMLElement,
    sx: number,
    sy: number,
    fallbackW: number,
    fallbackH: number,
    useCache = false,
    offsetY = 0,
  ) {
    if (typeof htmlCanvas.updateElementGeometry !== 'function') return;
    let w: number;
    let h: number;
    if (useCache) {
      let cached = btnSizeCache.get(el);
      if (!cached) {
        cached = { w: el.offsetWidth || fallbackW, h: el.offsetHeight || fallbackH };
        btnSizeCache.set(el, cached);
      }
      w = cached.w;
      h = cached.h;
    } else {
      w = el.offsetWidth || fallbackW;
      h = el.offsetHeight || fallbackH;
    }
    const canvasTransform = computeScreenSpaceCanvasTransform(sx, sy, w, h, offsetY).toDOMMatrix();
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
              updateDrawableGeometry(htmlCanvas, btn, sx, sy, 24, 24, true);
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
        const h = focusBadgeEl.offsetHeight || 56;
        const anchorY = getBadgeAnchorY(focusBadgeEl, 56);
        updateDrawableGeometry(htmlCanvas, focusBadgeEl, sx, sy, 120, 56, false, h * 0.5 - anchorY);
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
      const cssWidth = focusBadgeEl.offsetWidth || 120;
      const cssHeight = focusBadgeEl.offsetHeight || 56;
      const anchorY = getBadgeAnchorY(focusBadgeEl, 56);
      r.setHtmlFocusOverlay({
        screenX: sx,
        screenY: sy,
        cssWidth,
        cssHeight,
        anchorY,
      });
    } else {
      r.setHtmlFocusOverlay(null);
    }

    r.renderFrame(performance.now());
    store.notifyPaintRendered();
    syncDrawableGeometries(canvasEl as HtmlInCanvasElement, r);
    if (focused && (focusBadgeDirty || !focusBadgeEl)) {
      requestAnimationFrame(() => {
        if (store.focusedFeature && (focusBadgeDirty || !focusBadgeEl)) schedulePaint();
      });
    }
  }

  function findFeatureButton(featureId: string | null): HTMLElement | null {
    if (!navEl || !featureId) return null;
    for (const el of navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
      if (el.dataset.mapFeatureId === featureId) return el;
    }
    return null;
  }

  function focusFeatureButtonById(featureId: string | null) {
    if (!featureId) return;
    const btn = findFeatureButton(featureId);
    if (!btn) return;
    if (document.activeElement !== btn) {
      btn.focus({ preventScroll: true });
    }
  }

  function onFocusFeature(feature: MapA11yFeature) {
    activeLayer = getLayerForFeature(feature);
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

  function onActivateFeature(feature: MapA11yFeature) {
    if (feature.kind === 'realm') {
      store.activateMapFeature(feature);
      const cities = getLayerFeatures(a11yGroups, { kind: 'cities', realmKey: feature.id });
      const firstCity = cities[0];
      if (firstCity) {
        activeLayer = { kind: 'cities', realmKey: feature.id };
        focusFeatureButtonById(firstCity.id);
      }
      return;
    }
    if (feature.kind === 'city') {
      activeLayer = { kind: 'streets', settlementId: feature.settlementId };
      store.activateMapFeature(feature);
      return;
    }
    store.activateMapFeature(feature);
  }

  function focusRestoredTarget(featureId: string | null) {
    if (!featureId) {
      activeLayer = null;
      store.clearFocusedFeature();
      canvasEl?.focus({ preventScroll: true });
      return;
    }
    const targetFeature = featureById.get(featureId);
    if (targetFeature) {
      activeLayer = getLayerForFeature(targetFeature);
    }
    const btn = findFeatureButton(featureId);
    if (btn) {
      if (document.activeElement === btn) {
        store.consumeSuppressFocusCenter(featureId);
        if (targetFeature) store.focusedFeature = targetFeature;
        schedulePaint();
      } else {
        btn.focus({ preventScroll: true });
        store.consumeSuppressFocusCenter('');
      }
    } else {
      store.consumeSuppressFocusCenter('');
      activeLayer = null;
      store.clearFocusedFeature();
      canvasEl?.focus({ preventScroll: true });
    }
  }

  function stepUpOneLayer(currentFeature: MapA11yFeature | null) {
    lastMatchedSelectionKey = '';
    if (
      store.viewReturnStack.length > 0 ||
      store.activeStreetSettlementId !== null ||
      store.zoom >= STREET_A11Y_MIN_ZOOM
    ) {
      const res = store.stepBackFromMapView();
      if (res) {
        focusRestoredTarget(res.focusFeatureId);
        return;
      }
    }
    // If we jumped directly into a city via search/Ctrl+F (empty return stack), step up to its parent realm.
    if (currentFeature?.kind === 'city' && currentFeature.polityId !== null) {
      const parentRealmId = `realm-${currentFeature.polityId}`;
      activeLayer = { kind: 'realms' };
      focusFeatureButtonById(parentRealmId);
      return;
    }
    // From Realms layer (Layer 1) -> step back out to the Map Canvas (Layer 0).
    activeLayer = null;
    store.clearFocusedFeature();
    store.liveAnnouncement = 'Returned to map canvas.';
    canvasEl?.focus({ preventScroll: true });
  }

  function openFinder() {
    if (finderOpen) {
      finderFocusSeq++;
      return;
    }
    const active = document.activeElement;
    finderReturnFocusEl =
      active instanceof HTMLElement && active !== document.body && active !== document.documentElement
        ? active
        : canvasEl;
    finderPreLayer = activeLayer;
    finderPreFeature = store.focusedFeature;
    finderPreCamera = { lon: store.centerLon, lat: store.centerLat, zoom: store.zoom };
    finderDidPreview = false;
    finderOpen = true;
  }

  function onFinderPreview(feature: MapA11yFeature) {
    finderDidPreview = true;
    store.focusMapFeature(feature, { announce: false });
  }

  function closeFinderDismissed() {
    finderOpen = false;
    const prevLayer = finderPreLayer;
    const prevFeature = finderPreFeature;
    const prevCamera = finderPreCamera;
    const didPreview = finderDidPreview;
    const returnEl = finderReturnFocusEl;
    finderPreLayer = null;
    finderPreFeature = null;
    finderPreCamera = null;
    finderDidPreview = false;
    finderReturnFocusEl = null;

    if (didPreview && prevCamera) {
      store.restoreCameraView(prevCamera.lon, prevCamera.lat, prevCamera.zoom);
    }

    if (prevLayer === null) {
      activeLayer = null;
      store.clearFocusedFeature();
    } else if (prevFeature) {
      activeLayer = prevLayer;
      store.focusedFeature = prevFeature;
      schedulePaint();
    }

    const target = returnEl && returnEl.isConnected ? returnEl : canvasEl;
    target?.focus({ preventScroll: true });
  }

  function onFinderSelect(feature: MapA11yFeature) {
    finderOpen = false;
    finderPreLayer = null;
    finderPreFeature = null;
    finderPreCamera = null;
    finderDidPreview = false;
    finderReturnFocusEl = null;
    lastMatchedSelectionKey = '';
    const targetLayer = getLayerForFeature(feature);
    activeLayer = targetLayer;
    if (feature.kind === 'rural-site') {
      store.activateMapFeature(feature);
    } else {
      store.focusMapFeature(feature);
    }
    const btn = findFeatureButton(feature.id);
    if (btn) {
      suppressNextFocusFromSelectionId = feature.id;
      btn.focus({ preventScroll: true });
      if (suppressNextFocusFromSelectionId === feature.id) {
        suppressNextFocusFromSelectionId = null;
      }
      if (document.activeElement !== btn) {
        queueMicrotask(() => {
          if (finderOpen || store.focusedFeature?.id !== feature.id) return;
          activeLayer = targetLayer;
          suppressNextFocusFromSelectionId = feature.id;
          btn.focus({ preventScroll: true });
          if (suppressNextFocusFromSelectionId === feature.id) {
            suppressNextFocusFromSelectionId = null;
          }
        });
      }
    } else {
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
    activeLayer = getLayerForFeature(feature);
    store.focusMapFeature(feature);
    if (document.activeElement !== btn) {
      suppressNextFocusFromSelectionId = feature.id;
      btn.focus({ preventScroll: true });
      if (suppressNextFocusFromSelectionId === feature.id) {
        suppressNextFocusFromSelectionId = null;
      }
    }
  }

  function onFeatureKeyDown(e: KeyboardEvent, feature: MapA11yFeature) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const layer = activeLayer ?? getLayerForFeature(feature);
    // With the inspector open on this feature: Escape closes it and nothing else (focus and layer
    // stay), and Tab moves into it (owner, 2026-11-25: the popup must be reachable and closable
    // without losing the place on the map).
    if (store.inspectorShown && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      store.closeInspector();
      return;
    }
    // Space shows the item's details, or hides them if they are showing (owner, 2026-11-25: a
    // closed popup needs a way back; letters are taken by jump-to-name).
    if (e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      if (store.inspectorShown) store.closeInspector();
      else store.inspectPlace(feature.lon, feature.lat, feature);
      return;
    }
    if (store.inspected && e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      inspector?.enter(e.currentTarget as HTMLElement);
      return;
    }
    const siblings = getLayerFeatures(a11yGroups, layer);
    if (siblings.length === 0) return;
    const idx = siblings.findIndex((f) => f.id === feature.id);
    const currentIdx = idx >= 0 ? idx : 0;

    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown': {
        e.preventDefault();
        e.stopPropagation();
        const next = siblings[(currentIdx + 1) % siblings.length];
        if (next) focusFeatureButtonById(next.id);
        return;
      }
      case 'ArrowLeft':
      case 'ArrowUp': {
        e.preventDefault();
        e.stopPropagation();
        const prev = siblings[(currentIdx - 1 + siblings.length) % siblings.length];
        if (prev) focusFeatureButtonById(prev.id);
        return;
      }
      case 'Home': {
        e.preventDefault();
        e.stopPropagation();
        const first = siblings[0];
        if (first) focusFeatureButtonById(first.id);
        return;
      }
      case 'End': {
        e.preventDefault();
        e.stopPropagation();
        const last = siblings[siblings.length - 1];
        if (last) focusFeatureButtonById(last.id);
        return;
      }
      case 'Escape': {
        e.preventDefault();
        e.stopPropagation();
        stepUpOneLayer(feature);
        return;
      }
    }

    if (e.key.length === 1 && /^[a-z]$/i.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      const needle = e.key.toLowerCase();
      for (let offset = 1; offset <= siblings.length; offset++) {
        const cand = siblings[(currentIdx + offset) % siblings.length]!;
        if (cand.name.toLowerCase().startsWith(needle)) {
          focusFeatureButtonById(cand.id);
          return;
        }
      }
    }
  }

  let inspector: MapInspector | undefined = $state();

  /** Focus comes back from the inspector to the map feature it left, without moving the map or reopening the inspector. */
  function restoreFocusFromInspector(from: HTMLElement | null) {
    const id = from?.dataset.mapFeatureId;
    if (from?.isConnected && id) {
      store.suppressNextFocusCenterId = id;
      from.focus({ preventScroll: true });
      return;
    }
    canvasEl?.focus({ preventScroll: true });
  }

  function onShellFocusOut(e: FocusEvent) {
    const target = e.target as HTMLElement | null;
    if (target?.closest?.('[data-testid="map-location-finder"]')) {
      return;
    }
    // Focus moving on to something else in the map (into the inspector, or within it) has not left it.
    const next = e.relatedTarget as Node | null;
    if (next && shellEl?.contains(next)) return;
    queueMicrotask(() => {
      if (finderOpen) return;
      const active = document.activeElement;
      if (active && shellEl?.contains(active)) return;
      activeLayer = null;
      store.clearFocusedFeature();
    });
  }

  let lastSummaryRef: typeof store.summary = null;
  $effect(() => {
    const currentSummary = store.summary;
    if (currentSummary !== lastSummaryRef) {
      lastSummaryRef = currentSummary;
      activeLayer = null;
    }
  });

  $effect(() => {
    const pendingId = store.pendingFocusFeatureId;
    void a11yGroups;
    if (!pendingId || !navEl) return;
    const btn = findFeatureButton(pendingId);
    if (!btn) return;
    store.consumePendingFocusFeatureId();
    const target = featureById.get(pendingId);
    if (target) activeLayer = getLayerForFeature(target);
    if (document.activeElement !== btn) {
      suppressNextFocusAnnounceId = pendingId;
      btn.focus({ preventScroll: true });
      if (suppressNextFocusAnnounceId === pendingId) {
        suppressNextFocusAnnounceId = null;
      }
    }
  });

  $effect(() => {
    const focused = store.focusedFeature;
    const badge = focusBadgeEl;
    if (!htmlInCanvas) return;
    if (!focused || !badge) {
      schedulePaint();
      return;
    }
    focusBadgeDirty = true;
    schedulePaint();
    let cancelled = false;
    const rafId = requestAnimationFrame(() => {
      if (!cancelled && focusBadgeDirty && store.focusedFeature === focused) {
        schedulePaint();
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  });

  $effect(() => {
    void a11yGroups;
    void navEl;
    btnSizeCache = new WeakMap();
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
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (store.isGenerating || !store.summary) return;
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'f'
      ) {
        e.preventDefault();
        openFinder();
        return;
      }
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || finderOpen) {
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
      openFinder();
    };
    window.addEventListener('resize', syncCanvasSize);
    window.addEventListener('keydown', onWindowKeyDown);
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      unmounted = true;
      attached = true;
      clearTimeout(fallback);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
      window.removeEventListener('keydown', onWindowKeyDown);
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
    const insideMap = target === canvasEl || Boolean(navEl?.contains(target));
    if (!insideMap) return;

    const step = e.shiftKey ? 320 : 120;
    switch (e.key) {
      case 'Enter':
      case ' ':
        if (target === canvasEl) {
          e.preventDefault();
          if (
            store.activeStreetSettlementId !== null &&
            store.zoom >= STREET_A11Y_MIN_ZOOM
          ) {
            const streetLayer: MapNavLayer = {
              kind: 'streets',
              settlementId: store.activeStreetSettlementId,
            };
            const streetItems = getLayerFeatures(a11yGroups, streetLayer);
            if (streetItems[0]) {
              activeLayer = streetLayer;
              focusFeatureButtonById(streetItems[0].id);
              break;
            }
          }
          const realms = getLayerFeatures(a11yGroups, { kind: 'realms' });
          const firstRealm = realms[0];
          if (firstRealm) {
            activeLayer = { kind: 'realms' };
            focusFeatureButtonById(firstRealm.id);
          }
        }
        break;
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
        store.resetViewByKeyboard();
        if (target !== canvasEl) {
          activeLayer = null;
          store.clearFocusedFeature();
          canvasEl?.focus({ preventScroll: true });
        }
        break;
      }
      case 'Escape': {
        if (store.inspectorShown) {
          e.preventDefault();
          store.closeInspector();
          break;
        }
        if (target === canvasEl) {
          const res = store.stepBackFromMapView();
          if (res) {
            e.preventDefault();
            lastMatchedSelectionKey = '';
            focusRestoredTarget(res.focusFeatureId);
          }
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

  type ClickableSymbolResult =
    | { kind: 'a11y'; feature: MapA11yFeature }
    | { kind: 'natural-landmark'; landmark: NaturalLandmarkSummary }
    | { kind: 'volcano'; volcano: Volcano };

  /**
   * Finds the visible clickable map symbol (realm, city, ward, city landmark, rural site, volcano,
   * or natural landmark) actually drawn on screen under `(sx, sy)` by querying the renderer's
   * non-culled symbol quads directly, then resolving the matching feature or landmark.
   */
  function findClickableSymbolAt(sx: number, sy: number): ClickableSymbolResult | null {
    const r = store.getRenderer();
    if (!r) return null;
    const hit = r.queryVisibleSymbolAt(sx, sy);
    if (!hit) return null;

    const cam = r.camera;
    if (hit.kind === 'natural-landmark') {
      const list = store.summary?.naturalLandmarks ?? [];
      let bestNl: NaturalLandmarkSummary | null = null;
      let bestDist = 10;
      for (const nl of list) {
        const [fx, fy] = cam.lonLatToScreen(nl.lon, nl.lat);
        const d = Math.hypot(fx - hit.anchorScreenX, fy - hit.anchorScreenY);
        if (d <= bestDist) {
          bestDist = d;
          bestNl = nl;
        }
      }
      return bestNl ? { kind: 'natural-landmark', landmark: bestNl } : null;
    }

    if (hit.kind === 'volcano') {
      const list = store.summary?.volcanoes ?? [];
      let bestV: Volcano | null = null;
      let bestDist = 10;
      for (const v of list) {
        const [fx, fy] = cam.lonLatToScreen(v.lon, v.lat);
        const d = Math.hypot(fx - hit.anchorScreenX, fy - hit.anchorScreenY);
        if (d <= bestDist) {
          bestDist = d;
          bestV = v;
        }
      }
      return bestV ? { kind: 'volcano', volcano: bestV } : null;
    }

    const maxSnapPx = 8;
    let best: MapA11yFeature | null = null;
    let bestDist = maxSnapPx;

    const check = (f: MapA11yFeature) => {
      const [fx, fy] = cam.lonLatToScreen(f.lon, f.lat);
      const d = Math.hypot(fx - hit.anchorScreenX, fy - hit.anchorScreenY);
      if (d <= bestDist) {
        bestDist = d;
        best = f;
      }
    };

    for (const group of a11yGroups) {
      if (hit.kind === 'realm') {
        if (group.realm) check(group.realm);
        continue;
      }
      if (hit.kind === 'rural-site') {
        for (const rs of group.ruralSites ?? []) check(rs);
        continue;
      }
      for (const cityNode of group.cities) {
        if (hit.kind === 'city') {
          check(cityNode.feature);
        } else if (hit.kind === 'ward') {
          for (const w of cityNode.wards) check(w);
        } else if (hit.kind === 'landmark') {
          for (const lm of cityNode.landmarks) check(lm);
        }
      }
    }

    // Street-level rural-site micro-labels (z >= 14, emitted as ward-tier micro labels ~0.55*R south of site center)
    if (!best && hit.kind === 'ward') {
      const cosLat = Math.max(0.1, Math.cos((hit.lat * Math.PI) / 180));
      const pxPerMeter = (512 * 2 ** cam.zoom) / (2 * Math.PI * 6_371_008.8 * cosLat);
      bestDist = Math.max(64, Math.min(320, pxPerMeter * 340));
      for (const group of a11yGroups) {
        for (const rs of group.ruralSites ?? []) check(rs);
      }
    }

    return best ? { kind: 'a11y', feature: best } : null;
  }

  function applyHoveredSymbol(hitSym: ClickableSymbolResult | null): void {
    hoveredLabel = hitSym?.kind === 'a11y' ? hitSym.feature : null;
    hoveredNaturalLandmarkId = hitSym?.kind === 'natural-landmark' ? hitSym.landmark.id : null;
    hoveredVolcanoId = hitSym?.kind === 'volcano' ? hitSym.volcano.id : null;
  }

  function onPointerMove(e: PointerEvent) {
    const r = store.getRenderer();
    if (!r) return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Hover path (mouse moving with 0 buttons pressed)
    if (!activePointers.has(e.pointerId)) {
      applyHoveredSymbol(findClickableSymbolAt(sx, sy));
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
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const [lon, lat] = r.camera.screenToLonLat(sx, sy);
        const hitSym = findClickableSymbolAt(sx, sy);
        applyHoveredSymbol(hitSym);
        if (!hadMultiTouch && totalDist < 6) {
          if (e.target === canvasEl) {
            activeLayer = null;
            store.clearFocusedFeature();
            // Clicking any drawn label/icon (realm, city, ward, landmark, rural, natural) inspects it directly.
            if (hitSym?.kind === 'a11y') {
              const clickedFeature = hitSym.feature;
              store.cursorLon = clickedFeature.lon;
              store.cursorLat = clickedFeature.lat;
              store.inspectAt(clickedFeature.lon, clickedFeature.lat);
              store.inspectPlace(clickedFeature.lon, clickedFeature.lat, clickedFeature);
            } else if (hitSym?.kind === 'natural-landmark') {
              const clickedNatural = hitSym.landmark;
              store.cursorLon = clickedNatural.lon;
              store.cursorLat = clickedNatural.lat;
              store.inspectAt(clickedNatural.lon, clickedNatural.lat);
              store.inspectPlace(clickedNatural.lon, clickedNatural.lat, null, {
                forcedNaturalLandmarkId: clickedNatural.id,
              });
            } else if (hitSym?.kind === 'volcano') {
              const clickedVolcano = hitSym.volcano;
              store.cursorLon = clickedVolcano.lon;
              store.cursorLat = clickedVolcano.lat;
              store.inspectAt(clickedVolcano.lon, clickedVolcano.lat);
              store.inspectPlace(clickedVolcano.lon, clickedVolcano.lat, null, {
                forcedVolcanoId: clickedVolcano.id,
              });
            } else {
              store.cursorLon = lon;
              store.cursorLat = lat;
              store.inspectAt(lon, lat);
              store.inspectPlace(lon, lat);
            }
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
    applyHoveredSymbol(findClickableSymbolAt(sx, sy));
    store.cursorLon = lon;
    store.cursorLat = lat;
    store.inspectAt(lon, lat);
    schedulePaint();
  }
</script>

<!-- Delegates map keyboard shortcuts from child canvas and layered map navigation. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={shellEl}
  class="map-viewport-shell"
  class:is-layer-active={activeLayer !== null}
  data-map-layer={activeLayer?.kind ?? 'canvas'}
  onkeydown={onViewportKeyDown}
  onfocusout={onShellFocusOut}
>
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
    onfocus={(e) => {
      if (e.target === canvasEl && !finderOpen) {
        activeLayer = null;
        store.clearFocusedFeature();
      }
    }}
    data-hovered-label={hoveredLabel?.id ?? undefined}
    onpointerdown={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerCancel}
    onpointerleave={() => {
      hoveredLabel = null;
      hoveredNaturalLandmarkId = null;
      hoveredVolcanoId = null;
    }}
    onwheel={onWheel}
    style:cursor={isInteracting
      ? 'grabbing'
      : hoveredLabel || hoveredNaturalLandmarkId || hoveredVolcanoId !== null
        ? 'pointer'
        : 'grab'}
  >
    {#if htmlInCanvas}
      <MapA11yContent
        groups={a11yGroups}
        focusedFeature={store.focusedFeature}
        {focusFrame}
        htmlInCanvas={true}
        {onFocusFeature}
        {onActivateFeature}
        {onFeatureKeyDown}
        onBadgeElChange={(el) => (focusBadgeEl = el)}
        onNavElChange={(el) => (navEl = el)}
      />
    {/if}
  </canvas>

  {#if !htmlInCanvas && FallbackOverlay}
    <FallbackOverlay
      groups={a11yGroups}
      {featureById}
      focusedFeature={store.focusedFeature}
      {focusFrame}
      {focusedScreenPos}
      {projectFeature}
      viewportWidth={store.viewportWidth}
      viewportHeight={store.viewportHeight}
      {cameraKey}
      {onFocusFeature}
      {onActivateFeature}
      {onFeatureKeyDown}
      onNavElChange={(el) => (navEl = el)}
    />
  {/if}

  <MapInspector
    bind:this={inspector}
    {store}
    {cameraKey}
    {hoveredNaturalLandmarkId}
    hoveredWard={hoveredLabel?.kind === 'ward'
      ? { settlementId: hoveredLabel.settlementId, wardId: hoveredLabel.wardId }
      : null}
    restoreFocus={restoreFocusFromInspector}
  />

  <MapLocationFinder
    open={finderOpen}
    groups={a11yGroups}
    {activeLayer}
    focusSeq={finderFocusSeq}
    onPreviewFeature={onFinderPreview}
    onSelectFeature={onFinderSelect}
    onClose={closeFinderDismissed}
  />

  <p id="map-keyboard-help" class="visually-hidden">
    Use arrow keys to pan, plus and minus to zoom, 0 to reset view, Control+F or slash to find a location, or Enter to browse realms and cities inside the map. Inside a map layer, arrow keys move between items, Enter goes deeper, Escape steps back out, and Tab leaves the map. On an item, Space shows or hides its details popup. While the popup is open, Tab moves into it, Shift+Tab or Escape comes back to the item, and Escape on the item closes the popup.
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

  .map-viewport-shell.is-layer-active::after,
  .map-viewport-shell:has(.map-canvas:focus-visible)::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 15;
    pointer-events: none;
    box-shadow: inset 0 0 0 3px var(--accent-brass-strong);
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
    outline: none;
    box-shadow: none;
  }

  .map-live-region,
  #map-keyboard-help {
    user-select: none;
    -webkit-user-select: none;
  }
</style>
