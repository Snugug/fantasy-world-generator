// Pointer, touch, pinch-zoom, and fallback click handlers for `MapViewportView`.
import type { MapViewportView } from './map-viewport-view.svelte.js';

export const MOUSE_PAN_THRESHOLD_PX = 3;
export const TOUCH_PAN_THRESHOLD_PX = 12;
export const MOUSE_TAP_MAX_DIST_PX = 6;
export const TOUCH_TAP_MAX_DIST_PX = 14;
export const TOUCH_SYMBOL_EXTRA_PAD_PX = 12;
export const CLICK_DEDUP_WINDOW_MS = 500;

export interface ActivePointerEntry {
  x: number;
  y: number;
  pointerType: string;
}

/** `MapViewportView.releasePointerIfCaptured`. */
export function mapViewportViewReleasePointerIfCaptured(self: MapViewportView, pointerId: number): void {
  if (!self.capturedPointers.has(pointerId)) return;
  self.capturedPointers.delete(pointerId);
  try {
    self.canvasEl.releasePointerCapture(pointerId);
  } catch {
    // Ignore synthetic events without an active pointerId
  }
}

/** Clears all tracked pointers (e.g. on window blur or tab hidden) so stale touches cannot poison later taps. */
export function mapViewportViewResetPointers(self: MapViewportView): void {
  for (const pointerId of Array.from(self.capturedPointers)) {
    self.releasePointerIfCaptured(pointerId);
  }
  self.activePointers.clear();
  self.capturedPointers.clear();
  self.isInteracting = false;
  self.hasPanned = false;
  self.prevPinchMid = null;
  self.prevPinchDist = 0;
}

function isCanvasInspectionTarget(self: MapViewportView, target: EventTarget | null): boolean {
  const el = target as Element | null;
  if (!el) return false;
  if (typeof el.closest === 'function' && el.closest('[data-map-feature-id]')) return false;
  return el === self.canvasEl || Boolean(self.canvasEl?.contains(el));
}

function visibleAnchorCoords(
  r: MapRendererLike,
  featureLon: number,
  featureLat: number,
  clickLon: number,
  clickLat: number,
): [number, number] {
  const [fx, fy] = r.camera.lonLatToScreen(featureLon, featureLat);
  const onScreen = fx >= 0 && fx <= r.camera.widthPx && fy >= 0 && fy <= r.camera.heightPx;
  return onScreen ? [featureLon, featureLat] : [clickLon, clickLat];
}

/** Shared canvas tap/click inspection dispatch for both pointer-up and fallback click paths. */
export function mapViewportViewInspectCanvasPoint(
  self: MapViewportView,
  sx: number,
  sy: number,
  extraSymbolPadPx: number,
  isMouse: boolean,
): void {
  const r = self.props.store.getRenderer();
  if (!r) return;
  const [lon, lat] = r.camera.screenToLonLat(sx, sy);
  const hitSym = self.findClickableSymbolAt(sx, sy, extraSymbolPadPx);
  self.applyHoveredSymbol(isMouse ? hitSym : null);
  self.activeLayer = null;
  self.props.store.clearFocusedFeature();

  // Clicking or tapping any drawn label/icon (realm, city, ward, landmark, rural, natural, volcano) inspects it directly.
  if (hitSym?.kind === 'a11y') {
    const clickedFeature = hitSym.feature;
    // Realm titles can be vertically shifted off their capital star and span wide across the map;
    // anchor the inspector at the clicked title position instead of jumping to the polity anchor.
    const [aLon, aLat] =
      clickedFeature.kind === 'realm'
        ? [lon, lat]
        : visibleAnchorCoords(r, clickedFeature.lon, clickedFeature.lat, lon, lat);
    self.props.store.cursorLon = clickedFeature.lon;
    self.props.store.cursorLat = clickedFeature.lat;
    self.props.store.inspectAt(clickedFeature.lon, clickedFeature.lat);
    self.props.store.inspectPlace(aLon, aLat, clickedFeature);
  } else if (hitSym?.kind === 'natural-landmark') {
    const clickedNatural = hitSym.landmark;
    const [aLon, aLat] = visibleAnchorCoords(r, clickedNatural.lon, clickedNatural.lat, lon, lat);
    self.props.store.cursorLon = clickedNatural.lon;
    self.props.store.cursorLat = clickedNatural.lat;
    self.props.store.inspectAt(clickedNatural.lon, clickedNatural.lat);
    self.props.store.inspectPlace(aLon, aLat, null, {
      forcedNaturalLandmarkId: clickedNatural.id,
    });
  } else if (hitSym?.kind === 'volcano') {
    const clickedVolcano = hitSym.volcano;
    const [aLon, aLat] = visibleAnchorCoords(r, clickedVolcano.lon, clickedVolcano.lat, lon, lat);
    self.props.store.cursorLon = clickedVolcano.lon;
    self.props.store.cursorLat = clickedVolcano.lat;
    self.props.store.inspectAt(clickedVolcano.lon, clickedVolcano.lat);
    self.props.store.inspectPlace(aLon, aLat, null, {
      forcedVolcanoId: clickedVolcano.id,
    });
  } else {
    self.props.store.cursorLon = lon;
    self.props.store.cursorLat = lat;
    self.props.store.inspectAt(lon, lat);
    self.props.store.inspectPlace(lon, lat);
  }
}

/** `MapViewportView.onPointerDown`. */
export function mapViewportViewOnPointerDown(self: MapViewportView, e: PointerEvent): void {
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  // Purge stale entries of the same pointer type when a fresh primary gesture starts.
  // Per Pointer Events Level 3 §4.1.2, a primary touch only fires when no other touch is active.
  if (e.pointerType === 'mouse' || (e.pointerType === 'touch' && e.isPrimary)) {
    for (const [id, entry] of Array.from(self.activePointers.entries())) {
      if (entry.pointerType === e.pointerType && id !== e.pointerId) {
        self.activePointers.delete(id);
        self.releasePointerIfCaptured(id);
      }
    }
  }

  self.activePointers.set(e.pointerId, {
    x: e.clientX,
    y: e.clientY,
    pointerType: e.pointerType,
  });

  if (self.activePointers.size === 1) {
    self.isInteracting = true;
    self.downClientX = e.clientX;
    self.downClientY = e.clientY;
    self.downPointerType = e.pointerType;
    self.maxMoveDist = 0;
    self.hasPanned = false;
    self.hadMultiTouch = false;
    self.prevPinchMid = null;
    self.prevPinchDist = 0;
  } else if (self.activePointers.size >= 2) {
    self.isInteracting = true;
    self.hadMultiTouch = true;
    self.capturePinchBaseline();
  }
}

type MapRendererLike = NonNullable<ReturnType<MapViewportView['props']['store']['getRenderer']>>;

function updateCursorFromScreen(self: MapViewportView, r: MapRendererLike, sx: number, sy: number): void {
  const [lon, lat] = r.camera.screenToLonLat(sx, sy);
  self.props.store.cursorLon = lon;
  self.props.store.cursorLat = lat;
  self.props.store.inspectAt(lon, lat);
}

function handleSinglePointerMove(
  self: MapViewportView,
  r: MapRendererLike,
  e: PointerEvent,
  prev: ActivePointerEntry,
  sx: number,
  sy: number,
): void {
  const moveFromDown = Math.hypot(e.clientX - self.downClientX, e.clientY - self.downClientY);
  if (moveFromDown > self.maxMoveDist) self.maxMoveDist = moveFromDown;

  const panThreshold = e.pointerType === 'mouse' ? MOUSE_PAN_THRESHOLD_PX : TOUCH_PAN_THRESHOLD_PX;
  if (!self.hasPanned) {
    if (moveFromDown < panThreshold) return;
    self.hasPanned = true;
    if (!self.capturedPointers.has(e.pointerId)) {
      self.capturedPointers.add(e.pointerId);
      try {
        self.canvasEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without active pointerId
      }
    }
  }

  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  if (dx !== 0 || dy !== 0) {
    self.lastMatchedSelectionKey = '';
    r.camera.panPixels(dx, dy);
    self.props.store.onCameraMoved();
    self.schedulePaint();
  }
  updateCursorFromScreen(self, r, sx, sy);
}

function handleTwoPointerPinch(self: MapViewportView, r: MapRendererLike, rect: DOMRect): void {
  self.hadMultiTouch = true;
  self.hasPanned = true;
  const pts = Array.from(self.activePointers.values());
  const p1 = pts[0]!;
  const p2 = pts[1]!;
  const midX = (p1.x + p2.x) * 0.5;
  const midY = (p1.y + p2.y) * 0.5;
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

  if (self.prevPinchMid !== null && self.prevPinchDist > 4 && dist > 4) {
    const dx = midX - self.prevPinchMid.x;
    const dy = midY - self.prevPinchMid.y;
    if (dx !== 0 || dy !== 0) r.camera.panPixels(dx, dy);
    const zoomDelta = Math.log2(dist / self.prevPinchDist);
    if (Math.abs(zoomDelta) > 1e-5) {
      r.camera.zoomAtScreenPoint(zoomDelta, midX - rect.left, midY - rect.top);
    }
    self.props.store.onCameraMoved();
    self.schedulePaint();
  }

  self.prevPinchMid = { x: midX, y: midY };
  self.prevPinchDist = dist;
}

/** `MapViewportView.onPointerMove`. */
export function mapViewportViewOnPointerMove(self: MapViewportView, e: PointerEvent): void {
  const r = self.props.store.getRenderer();
  if (!r) return;
  const rect = self.canvasEl.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  // Hover path (mouse moving with 0 buttons pressed; ignore stray non-mouse hover moves)
  if (!self.activePointers.has(e.pointerId)) {
    if (e.pointerType !== 'mouse') return;
    self.applyHoveredSymbol(self.findClickableSymbolAt(sx, sy));
    updateCursorFromScreen(self, r, sx, sy);
    return;
  }

  const prev = self.activePointers.get(e.pointerId)!;
  self.activePointers.set(e.pointerId, {
    x: e.clientX,
    y: e.clientY,
    pointerType: e.pointerType,
  });

  if (self.activePointers.size === 1) {
    handleSinglePointerMove(self, r, e, prev, sx, sy);
  } else if (self.activePointers.size === 2) {
    handleTwoPointerPinch(self, r, rect);
  }
}

/** `MapViewportView.onPointerUp`. */
export function mapViewportViewOnPointerUp(self: MapViewportView, e: PointerEvent): void {
  if (!self.activePointers.has(e.pointerId)) return;
  self.activePointers.delete(e.pointerId);
  self.releasePointerIfCaptured(e.pointerId);

  self.capturePinchBaseline();

  if (self.activePointers.size === 0) {
    self.isInteracting = false;
    self.lastPointerGestureEndMs = performance.now();
    const isTouchOrPen = e.pointerType !== 'mouse' && self.downPointerType !== 'mouse';
    const tapMaxDist = isTouchOrPen ? TOUCH_TAP_MAX_DIST_PX : MOUSE_TAP_MAX_DIST_PX;
    const totalDist = Math.max(
      self.maxMoveDist,
      Math.hypot(e.clientX - self.downClientX, e.clientY - self.downClientY),
    );
    const r = self.props.store.getRenderer();
    if (!r) return;
    const rect = self.canvasEl.getBoundingClientRect();
    if (!self.hadMultiTouch && !self.hasPanned && totalDist < tapMaxDist) {
      if (isCanvasInspectionTarget(self, e.target)) {
        // On touch/pen, inspect where the finger landed rather than where the pad rolled on lift-off.
        const sx = (isTouchOrPen ? self.downClientX : e.clientX) - rect.left;
        const sy = (isTouchOrPen ? self.downClientY : e.clientY) - rect.top;
        mapViewportViewInspectCanvasPoint(
          self,
          sx,
          sy,
          isTouchOrPen ? TOUCH_SYMBOL_EXTRA_PAD_PX : 0,
          !isTouchOrPen,
        );
      }
    } else if (!isTouchOrPen) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      self.applyHoveredSymbol(self.findClickableSymbolAt(sx, sy));
      self.props.store.cursorLon = lon;
      self.props.store.cursorLat = lat;
      self.props.store.inspectAt(lon, lat);
    }
  }
}

/** `MapViewportView.onPointerCancel`. */
export function mapViewportViewOnPointerCancel(self: MapViewportView, e: PointerEvent): void {
  self.activePointers.delete(e.pointerId);
  self.releasePointerIfCaptured(e.pointerId);
  self.capturePinchBaseline();
  if (self.activePointers.size === 0) {
    self.isInteracting = false;
  }
}

/** `MapViewportView.onLostPointerCapture`. */
export function mapViewportViewOnLostPointerCapture(self: MapViewportView, e: PointerEvent): void {
  self.capturedPointers.delete(e.pointerId);
  if (!self.activePointers.has(e.pointerId)) return;
  self.activePointers.delete(e.pointerId);
  self.capturePinchBaseline();
  if (self.activePointers.size === 0) {
    self.isInteracting = false;
  }
}

/** Fallback click handler for touch/AT environments that dispatch `click` without a paired `pointerup`. */
export function mapViewportViewOnCanvasClick(self: MapViewportView, e: MouseEvent): void {
  if (
    self.lastPointerGestureEndMs > 0 &&
    performance.now() - self.lastPointerGestureEndMs < CLICK_DEDUP_WINDOW_MS
  ) {
    return;
  }
  if (e.detail === 0 && e.clientX === 0 && e.clientY === 0) return;
  if (!isCanvasInspectionTarget(self, e.target)) return;
  const rect = self.canvasEl.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const pType = (e as PointerEvent).pointerType;
  const isCoarse = pType
    ? pType !== 'mouse'
    : typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
  mapViewportViewInspectCanvasPoint(
    self,
    sx,
    sy,
    isCoarse ? TOUCH_SYMBOL_EXTRA_PAD_PX : 0,
    !isCoarse,
  );
}
