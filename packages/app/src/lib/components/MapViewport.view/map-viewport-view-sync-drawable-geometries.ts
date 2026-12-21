// `mapViewportViewSchedulePaint`, `mapViewportViewApplyCanvasSize`, `mapViewportViewUpdateDrawableGeometry`, `mapViewportViewSyncDrawableGeometries`, `mapViewportViewHandleCanvasPaint`, `mapViewportViewFocusFeatureButtonById` and what goes with them.
import type { CanvasPaintEventLike, HtmlInCanvasElement } from '../../map-a11y/feature-detect.js';
import {
  computeScreenSpaceCanvasTransform,
  getLayerFeatures,
  getLayerForFeature,
  type MapA11yFeature,
  STREET_A11Y_MIN_ZOOM,
} from '../../map-a11y/model.js';
import type { MapViewportView } from './map-viewport-view.svelte.js';
import type { StudioRendererClient } from '../../renderer/studio-renderer-client.js';

const paintWatchdogByView = new WeakMap<MapViewportView, number>();

function cancelPaintWatchdog(self: MapViewportView): void {
  const id = paintWatchdogByView.get(self);
  if (id !== undefined) {
    paintWatchdogByView.delete(self);
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  }
}

/** `MapViewportView.schedulePaint`. */
export function mapViewportViewSchedulePaint(self: MapViewportView) {
  const r = self.props.store.getRenderer();
  if (!r) return;
  if (self.htmlInCanvas) {
    const htmlCanvas = self.canvasEl as HtmlInCanvasElement | undefined;
    if (typeof htmlCanvas?.requestPaint === 'function') {
      htmlCanvas.requestPaint();
      // Guard against dropped/suppressed `onpaint` callbacks (e.g. inert/occluded canvas or tab
      // switches): if `handleCanvasPaint` hasn't run within 2 animation frames, paint directly.
      if (typeof requestAnimationFrame === 'function' && !paintWatchdogByView.has(self)) {
        const outer = requestAnimationFrame(() => {
          const inner = requestAnimationFrame(() => {
            paintWatchdogByView.delete(self);
            const cur = self.props.store.getRenderer();
            if (!cur) return;
            cur.renderFrame(performance.now());
            self.props.store.notifyPaintRendered();
            self.syncDrawableGeometries(htmlCanvas, cur);
          });
          paintWatchdogByView.set(self, inner);
        });
        paintWatchdogByView.set(self, outer);
      }
      return;
    }
  }
  cancelPaintWatchdog(self);
  r.renderFrame(performance.now());
  self.props.store.notifyPaintRendered();
}

/** `MapViewportView.applyCanvasSize`. */
export function mapViewportViewApplyCanvasSize(self: MapViewportView, cssW: number, cssH: number, pixelW: number, pixelH: number, syncRender: boolean) {
  if (!self.canvasEl) return;
  const nextW = Math.max(1, Math.floor(pixelW));
  const nextH = Math.max(1, Math.floor(pixelH));
  // Never mutate .width/.height on a canvas after transferControlToOffscreen() (throws InvalidStateError).
  if (self.htmlInCanvas || !self.canvasAttached) {
    if (self.canvasEl.width !== nextW) self.canvasEl.width = nextW;
    if (self.canvasEl.height !== nextH) self.canvasEl.height = nextH;
  }
  if (self.htmlInCanvas && self.renderCanvasEl && !self.canvasAttached) {
    if (self.renderCanvasEl.width !== nextW) self.renderCanvasEl.width = nextW;
    if (self.renderCanvasEl.height !== nextH) self.renderCanvasEl.height = nextH;
  }
  const r = self.props.store.getRenderer();
  if (r) {
    const dpr = cssW > 0 ? pixelW / cssW : window.devicePixelRatio || 1;
    r.resizeViewport(cssW, cssH, dpr);
    self.props.store.syncCameraFromRenderer();
    if (syncRender) {
      r.renderFrame(performance.now());
      if (self.htmlInCanvas) {
        self.schedulePaint();
      }
    } else {
      self.schedulePaint();
    }
  }
}

/** `MapViewportView.updateDrawableGeometry`. */
export function mapViewportViewUpdateDrawableGeometry(self: MapViewportView, htmlCanvas: HtmlInCanvasElement, el: HTMLElement, sx: number, sy: number, fallbackW: number, fallbackH: number, useCache: boolean, offsetY: number) {
  if (typeof htmlCanvas.updateElementGeometry !== 'function') return;
  let w: number;
  let h: number;
  if (useCache) {
    let cached = self.btnSizeCache.get(el);
    if (!cached) {
      cached = { w: el.offsetWidth || fallbackW, h: el.offsetHeight || fallbackH };
      self.btnSizeCache.set(el, cached);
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
  self.activeGeometryEls.add(el);
}

/** `MapViewportView.syncDrawableGeometries`. */
export function mapViewportViewSyncDrawableGeometries(self: MapViewportView, htmlCanvas: HtmlInCanvasElement, renderer: StudioRendererClient) {
  try {
    const vw = renderer.camera.widthPx;
    const vh = renderer.camera.heightPx;

    if (self.navEl) {
      const navKey = `${renderer.camera.centerLon.toFixed(6)}|${renderer.camera.centerLat.toFixed(6)}|${renderer.camera.zoom.toFixed(5)}|${vw}|${vh}|${self.navGeometryRevision}`;
      if (navKey !== self.lastNavGeometryKey) {
        self.lastNavGeometryKey = navKey;
        for (const btn of self.navEl.querySelectorAll<HTMLElement>('[data-map-feature-id]')) {
          const feature = self.featureById.get(btn.dataset.mapFeatureId ?? '');
          if (!feature) {
            self.clearDrawableGeometry(htmlCanvas, btn);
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
            self.updateDrawableGeometry(htmlCanvas, btn, sx, sy, 24, 24, true);
          } else {
            self.clearDrawableGeometry(htmlCanvas, btn);
          }
        }
      }
    }

    if (self.prevFocusBadgeEl && self.prevFocusBadgeEl !== self.focusBadgeEl) {
      self.clearDrawableGeometry(htmlCanvas, self.prevFocusBadgeEl);
    }
    self.prevFocusBadgeEl = self.focusBadgeEl;

    const focused = self.props.store.focusedFeature;
    if (self.focusBadgeEl && focused) {
      const [sx, sy] = renderer.camera.lonLatToScreen(focused.lon, focused.lat);
      const h = self.focusBadgeEl.offsetHeight || 56;
      const anchorY = self.getBadgeAnchorY(self.focusBadgeEl, 56);
      self.updateDrawableGeometry(htmlCanvas, self.focusBadgeEl, sx, sy, 120, 56, false, h * 0.5 - anchorY);
    } else if (self.focusBadgeEl) {
      self.clearDrawableGeometry(htmlCanvas, self.focusBadgeEl);
    }
  } catch (err) {
    if (!self.warnedGeometrySync) {
      self.warnedGeometrySync = true;
      console.warn('[MapViewport] HTML-in-Canvas geometry sync failed:', err);
    }
  }
}

/** `MapViewportView.handleCanvasPaint`. */
export function mapViewportViewHandleCanvasPaint(self: MapViewportView, event: CanvasPaintEventLike) {
  cancelPaintWatchdog(self);
  const r = self.props.store.getRenderer();
  if (!r) return;

  const focused = self.props.store.focusedFeature;
  if (focused && self.focusBadgeEl) {
    if (self.focusBadgeDirty || event.changedElements?.includes(self.focusBadgeEl)) {
      const ok = r.syncHtmlFocusOverlay(self.focusBadgeEl);
      if (ok) self.focusBadgeDirty = false;
    }
    const [sx, sy] = r.camera.lonLatToScreen(focused.lon, focused.lat);
    const cssWidth = self.focusBadgeEl.offsetWidth || 120;
    const cssHeight = self.focusBadgeEl.offsetHeight || 56;
    const anchorY = self.getBadgeAnchorY(self.focusBadgeEl, 56);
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
  self.props.store.notifyPaintRendered();
  self.syncDrawableGeometries(self.canvasEl as HtmlInCanvasElement, r);
  if (focused && (self.focusBadgeDirty || !self.focusBadgeEl)) {
    requestAnimationFrame(() => {
      if (self.props.store.focusedFeature && (self.focusBadgeDirty || !self.focusBadgeEl)) self.schedulePaint();
    });
  }
}

/** `MapViewportView.focusFeatureButtonById`. */
export function mapViewportViewFocusFeatureButtonById(self: MapViewportView, featureId: string | null) {
  if (!featureId) return;
  const btn = self.findFeatureButton(featureId);
  if (!btn) return;
  if (document.activeElement !== btn) {
    btn.focus({ preventScroll: true });
  }
}

/** `MapViewportView.onFocusFeature`. */
export function mapViewportViewOnFocusFeature(self: MapViewportView, feature: MapA11yFeature) {
  self.activeLayer = getLayerForFeature(feature);
  if (self.props.store.consumeSuppressFocusCenter(feature.id)) {
    self.props.store.focusedFeature = feature;
    self.schedulePaint();
    return;
  }
  if (self.suppressNextFocusFromSelectionId === feature.id) {
    self.suppressNextFocusFromSelectionId = null;
    return;
  }
  if (self.suppressNextFocusAnnounceId === feature.id) {
    self.suppressNextFocusAnnounceId = null;
    self.props.store.focusMapFeature(feature, { announce: false });
    return;
  }
  self.props.store.focusMapFeature(feature);
}

/** `MapViewportView.onActivateFeature`. */
export function mapViewportViewOnActivateFeature(self: MapViewportView, feature: MapA11yFeature) {
  if (feature.kind === 'realm') {
    self.props.store.activateMapFeature(feature);
    const cities = getLayerFeatures(self.a11yGroups, { kind: 'cities', realmKey: feature.id });
    const firstCity = cities[0];
    if (firstCity) {
      self.activeLayer = { kind: 'cities', realmKey: feature.id };
      self.focusFeatureButtonById(firstCity.id);
    }
    return;
  }
  if (feature.kind === 'city') {
    self.activeLayer = { kind: 'streets', settlementId: feature.settlementId };
    self.props.store.activateMapFeature(feature);
    return;
  }
  self.props.store.activateMapFeature(feature);
}

/** `MapViewportView.focusRestoredTarget`. */
export function mapViewportViewFocusRestoredTarget(self: MapViewportView, featureId: string | null) {
  if (!featureId) {
    self.activeLayer = null;
    self.props.store.clearFocusedFeature();
    self.canvasEl?.focus({ preventScroll: true });
    return;
  }
  const targetFeature = self.featureById.get(featureId);
  if (targetFeature) {
    self.activeLayer = getLayerForFeature(targetFeature);
  }
  const btn = self.findFeatureButton(featureId);
  if (btn) {
    if (document.activeElement === btn) {
      self.props.store.consumeSuppressFocusCenter(featureId);
      if (targetFeature) self.props.store.focusedFeature = targetFeature;
      self.schedulePaint();
    } else {
      btn.focus({ preventScroll: true });
      self.props.store.consumeSuppressFocusCenter('');
    }
  } else {
    self.props.store.consumeSuppressFocusCenter('');
    self.activeLayer = null;
    self.props.store.clearFocusedFeature();
    self.canvasEl?.focus({ preventScroll: true });
  }
}

/** `MapViewportView.stepUpOneLayer`. */
export function mapViewportViewStepUpOneLayer(self: MapViewportView, currentFeature: MapA11yFeature | null) {
  self.lastMatchedSelectionKey = '';
  if (
    self.props.store.viewReturnStack.length > 0 ||
    self.props.store.activeStreetSettlementId !== null ||
    self.props.store.zoom >= STREET_A11Y_MIN_ZOOM
  ) {
    const res = self.props.store.stepBackFromMapView();
    if (res) {
      self.focusRestoredTarget(res.focusFeatureId);
      return;
    }
  }
  // If we jumped directly into a city via search/Ctrl+F (empty return stack), step up to its parent realm.
  if (currentFeature?.kind === 'city' && currentFeature.polityId !== null) {
    const parentRealmId = `realm-${currentFeature.polityId}`;
    self.activeLayer = { kind: 'realms' };
    self.focusFeatureButtonById(parentRealmId);
    return;
  }
  // From Realms layer (Layer 1) -> step back out to the Map Canvas (Layer 0).
  self.activeLayer = null;
  self.props.store.clearFocusedFeature();
  self.props.store.liveAnnouncement = 'Returned to map canvas.';
  self.canvasEl?.focus({ preventScroll: true });
}

/** `MapViewportView.openFinder`. */
export function mapViewportViewOpenFinder(self: MapViewportView) {
  if (self.finderOpen) {
    self.finderFocusSeq++;
    return;
  }
  const active = document.activeElement;
  self.finderReturnFocusEl =
    active instanceof HTMLElement && active !== document.body && active !== document.documentElement
      ? active
      : self.canvasEl;
  self.finderPreLayer = self.activeLayer;
  self.finderPreFeature = self.props.store.focusedFeature;
  self.finderPreCamera = { lon: self.props.store.centerLon, lat: self.props.store.centerLat, zoom: self.props.store.zoom };
  self.finderDidPreview = false;
  self.finderOpen = true;
}
