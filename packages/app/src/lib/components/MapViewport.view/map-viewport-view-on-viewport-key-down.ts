// `mapViewportViewOnViewportKeyDown`, `mapViewportViewOnPointerDown`, `mapViewportViewFindClickableSymbolAt`, `mapViewportViewApplyHoveredSymbol`, `mapViewportViewOnPointerMove`.
import type { Volcano } from '@fantasy-maps/core';
import type { NaturalLandmarkSummary } from '../../../worker/protocol.js';
import { getLayerFeatures, type MapA11yFeature, type MapNavLayer, STREET_A11Y_MIN_ZOOM } from '../../map-a11y/model.js';
import type { MapViewportView } from './map-viewport-view.svelte.js';

export type ClickableSymbolResult =
  | { kind: 'a11y'; feature: MapA11yFeature }
  | { kind: 'natural-landmark'; landmark: NaturalLandmarkSummary }
  | { kind: 'volcano'; volcano: Volcano };

/** `MapViewportView.onViewportKeyDown`. */
export function mapViewportViewOnViewportKeyDown(self: MapViewportView, e: KeyboardEvent) {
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
  const insideMap = target === self.canvasEl || Boolean(self.navEl?.contains(target));
  if (!insideMap) return;

  const step = e.shiftKey ? 320 : 120;
  switch (e.key) {
    case 'Enter':
    case ' ':
      if (target === self.canvasEl) {
        e.preventDefault();
        if (
          self.props.store.activeStreetSettlementId !== null &&
          self.props.store.zoom >= STREET_A11Y_MIN_ZOOM
        ) {
          const streetLayer: MapNavLayer = {
            kind: 'streets',
            settlementId: self.props.store.activeStreetSettlementId,
          };
          const streetItems = getLayerFeatures(self.a11yGroups, streetLayer);
          if (streetItems[0]) {
            self.activeLayer = streetLayer;
            self.focusFeatureButtonById(streetItems[0].id);
            break;
          }
        }
        const realms = getLayerFeatures(self.a11yGroups, { kind: 'realms' });
        const firstRealm = realms[0];
        if (firstRealm) {
          self.activeLayer = { kind: 'realms' };
          self.focusFeatureButtonById(firstRealm.id);
        }
      }
      break;
    case 'ArrowUp':
      if (target !== self.canvasEl) return;
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.panByKeyboard(0, step, 'north');
      break;
    case 'ArrowDown':
      if (target !== self.canvasEl) return;
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.panByKeyboard(0, -step, 'south');
      break;
    case 'ArrowLeft':
      if (target !== self.canvasEl) return;
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.panByKeyboard(step, 0, 'west');
      break;
    case 'ArrowRight':
      if (target !== self.canvasEl) return;
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.panByKeyboard(-step, 0, 'east');
      break;
    case '+':
    case '=':
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.zoomByKeyboard(0.8);
      break;
    case '-':
    case '_':
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.zoomByKeyboard(-0.8);
      break;
    case '0': {
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.resetViewByKeyboard();
      if (target !== self.canvasEl) {
        self.activeLayer = null;
        self.props.store.clearFocusedFeature();
        self.canvasEl?.focus({ preventScroll: true });
      }
      break;
    }
    case 'Escape': {
      if (self.props.store.inspectorShown) {
        e.preventDefault();
        self.props.store.closeInspector();
        break;
      }
      if (target === self.canvasEl) {
        const res = self.props.store.stepBackFromMapView();
        if (res) {
          e.preventDefault();
          self.lastMatchedSelectionKey = '';
          self.focusRestoredTarget(res.focusFeatureId);
        }
      }
      break;
    }
    case '/':
      e.preventDefault();
      self.openFinder();
      break;
  }
}

/** `MapViewportView.onPointerDown`. */
export function mapViewportViewOnPointerDown(self: MapViewportView, e: PointerEvent) {
  if (e.pointerType === 'mouse' && e.button !== 0) return;

  self.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (self.activePointers.size === 1) {
    self.isInteracting = true;
    self.downClientX = e.clientX;
    self.downClientY = e.clientY;
    self.maxMoveDist = 0;
    self.hadMultiTouch = false;
    self.prevPinchMid = null;
    self.prevPinchDist = 0;
  } else if (self.activePointers.size >= 2) {
    self.isInteracting = true;
    self.hadMultiTouch = true;
    self.capturePinchBaseline();
  }
}

/**
 * Finds the visible clickable map symbol (realm, city, ward, city landmark, rural site, volcano,
 * or natural landmark) actually drawn on screen under `(sx, sy)` by querying the renderer's
 * non-culled symbol quads directly, then resolving the matching feature or landmark.
 */
export function mapViewportViewFindClickableSymbolAt(
  self: MapViewportView,
  sx: number,
  sy: number,
): ClickableSymbolResult | null {
  const r = self.props.store.getRenderer();
  if (!r) return null;
  const hit = r.queryVisibleSymbolAt(sx, sy);
  if (!hit) return null;

  const cam = r.camera;
  if (hit.kind === 'natural-landmark') {
    const list = self.props.store.summary?.naturalLandmarks ?? [];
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
    const list = self.props.store.summary?.volcanoes ?? [];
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

  for (const group of self.a11yGroups) {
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
    for (const group of self.a11yGroups) {
      for (const rs of group.ruralSites ?? []) check(rs);
    }
  }

  return best ? { kind: 'a11y', feature: best } : null;
}

export function mapViewportViewApplyHoveredSymbol(
  self: MapViewportView,
  hitSym: ClickableSymbolResult | null,
): void {
  self.hoveredLabel = hitSym?.kind === 'a11y' ? hitSym.feature : null;
  self.hoveredNaturalLandmarkId = hitSym?.kind === 'natural-landmark' ? hitSym.landmark.id : null;
  self.hoveredVolcanoId = hitSym?.kind === 'volcano' ? hitSym.volcano.id : null;
}

/** `MapViewportView.onPointerMove`. */
export function mapViewportViewOnPointerMove(self: MapViewportView, e: PointerEvent) {
  const r = self.props.store.getRenderer();
  if (!r) return;
  const rect = self.canvasEl.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;

  // Hover path (mouse moving with 0 buttons pressed)
  if (!self.activePointers.has(e.pointerId)) {
    self.applyHoveredSymbol(self.findClickableSymbolAt(sx, sy));
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    self.props.store.cursorLon = lon;
    self.props.store.cursorLat = lat;
    self.props.store.inspectAt(lon, lat);
    return;
  }

  const prev = self.activePointers.get(e.pointerId)!;
  self.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (self.activePointers.size === 1) {
    const moveFromDown = Math.hypot(e.clientX - self.downClientX, e.clientY - self.downClientY);
    if (moveFromDown > self.maxMoveDist) self.maxMoveDist = moveFromDown;

    if (moveFromDown > 3 && !self.capturedPointers.has(e.pointerId)) {
      self.capturedPointers.add(e.pointerId);
      try {
        self.canvasEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without active pointerId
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
    const [lon, lat] = r.camera.screenToLonLat(sx, sy);
    self.props.store.cursorLon = lon;
    self.props.store.cursorLat = lat;
    self.props.store.inspectAt(lon, lat);
    return;
  }

  if (self.activePointers.size === 2) {
    self.hadMultiTouch = true;
    const pts = Array.from(self.activePointers.values());
    const p1 = pts[0]!;
    const p2 = pts[1]!;
    const midX = (p1.x + p2.x) * 0.5;
    const midY = (p1.y + p2.y) * 0.5;
    const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);

    if (self.prevPinchMid !== null && self.prevPinchDist > 4 && dist > 4) {
      const dx = midX - self.prevPinchMid.x;
      const dy = midY - self.prevPinchMid.y;
      if (dx !== 0 || dy !== 0) {
        r.camera.panPixels(dx, dy);
      }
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
}
