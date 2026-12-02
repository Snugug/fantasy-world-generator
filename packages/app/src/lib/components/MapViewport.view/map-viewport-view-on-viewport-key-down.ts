// `mapViewportViewOnViewportKeyDown`, `mapViewportViewFindClickableSymbolAt`, `mapViewportViewApplyHoveredSymbol`.
import type { Volcano } from '@fantasy-maps/core';
import type { NaturalLandmarkSummary } from '../../../worker/protocol.js';
import { getLayerFeatures, type MapA11yFeature, type MapNavLayer, STREET_A11Y_MIN_ZOOM } from '../../map-a11y/model.js';
import type { MapViewportView } from './map-viewport-view.svelte.js';

export type ClickableSymbolResult =
  | { kind: 'a11y'; feature: MapA11yFeature }
  | { kind: 'natural-landmark'; landmark: NaturalLandmarkSummary }
  | { kind: 'volcano'; volcano: Volcano };

/**
 * Enter on the map with the inspector open goes into the item it shows (#6): the same as Enter on
 * that item on the map, with focus on it at its own depth. Lakes, peaks, forests and volcanoes,
 * which are not map items, are zoomed to. False when the inspector shows nothing to go into.
 */
function zoomToInspected(self: MapViewportView): boolean {
  const store = self.props.store;
  const inspected = store.inspected;
  const feature = self.inspectedFeature();
  if (feature) {
    void self.focusFeatureInPlace(feature).then(() => self.onActivateFeature(feature));
    return true;
  }
  if (inspected?.forcedNaturalLandmarkId) {
    store.goToNaturalLandmark(inspected.forcedNaturalLandmarkId);
    return true;
  }
  if (inspected?.forcedVolcanoId != null) {
    store.goToVolcano(inspected.forcedVolcanoId);
    return true;
  }
  return false;
}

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
        if (self.props.store.inspectorShown && zoomToInspected(self)) break;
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

/**
 * Finds the visible clickable map symbol (realm, city, ward, city landmark, rural site, volcano,
 * or natural landmark) actually drawn on screen under `(sx, sy)` by querying the renderer's
 * non-culled symbol quads directly, then resolving the matching feature or landmark.
 */
export function mapViewportViewFindClickableSymbolAt(
  self: MapViewportView,
  sx: number,
  sy: number,
  extraPadPx: number = 0,
): ClickableSymbolResult | null {
  const r = self.props.store.getRenderer();
  if (!r) return null;
  const hit = r.queryVisibleSymbolAt(sx, sy, extraPadPx);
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
