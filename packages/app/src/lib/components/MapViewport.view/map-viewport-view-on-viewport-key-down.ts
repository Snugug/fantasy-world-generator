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

function isIgnoredViewportKeyTarget(target: HTMLElement): boolean {
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT' ||
    target.isContentEditable ||
    Boolean(target.closest('[data-testid="map-location-finder"]'))
  );
}

function enterCanvasKeyboardLayer(self: MapViewportView): void {
  if (self.props.store.inspectorShown && zoomToInspected(self)) return;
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
      return;
    }
  }
  const firstRealm = getLayerFeatures(self.a11yGroups, { kind: 'realms' })[0];
  if (firstRealm) {
    self.activeLayer = { kind: 'realms' };
    self.focusFeatureButtonById(firstRealm.id);
  }
}

const ARROW_PAN_DIRECTIONS: Record<
  string,
  { dxSign: number; dySign: number; dir: 'north' | 'south' | 'west' | 'east' }
> = {
  ArrowUp: { dxSign: 0, dySign: 1, dir: 'north' },
  ArrowDown: { dxSign: 0, dySign: -1, dir: 'south' },
  ArrowLeft: { dxSign: 1, dySign: 0, dir: 'west' },
  ArrowRight: { dxSign: -1, dySign: 0, dir: 'east' },
};

function handleViewportEscape(self: MapViewportView, target: HTMLElement, e: KeyboardEvent): void {
  if (self.props.store.inspectorShown) {
    e.preventDefault();
    self.props.store.closeInspector();
    return;
  }
  if (target === self.canvasEl) {
    const res = self.props.store.stepBackFromMapView();
    if (res) {
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.focusRestoredTarget(res.focusFeatureId);
    }
  }
}

/** `MapViewportView.onViewportKeyDown`. */
export function mapViewportViewOnViewportKeyDown(self: MapViewportView, e: KeyboardEvent) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (!target || isIgnoredViewportKeyTarget(target)) return;
  if (target !== self.canvasEl && !self.navEl?.contains(target)) return;

  const pan = ARROW_PAN_DIRECTIONS[e.key];
  if (pan) {
    if (target !== self.canvasEl) return;
    const step = e.shiftKey ? 320 : 120;
    e.preventDefault();
    self.lastMatchedSelectionKey = '';
    self.props.store.panByKeyboard(pan.dxSign * step, pan.dySign * step, pan.dir);
    return;
  }

  switch (e.key) {
    case 'Enter':
    case ' ':
      if (target === self.canvasEl) {
        e.preventDefault();
        enterCanvasKeyboardLayer(self);
      }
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
    case '0':
      e.preventDefault();
      self.lastMatchedSelectionKey = '';
      self.props.store.resetViewByKeyboard();
      if (target !== self.canvasEl) {
        self.activeLayer = null;
        self.props.store.clearFocusedFeature();
        self.canvasEl?.focus({ preventScroll: true });
      }
      break;
    case 'Escape':
      handleViewportEscape(self, target, e);
      break;
    case '/':
      e.preventDefault();
      self.openFinder();
      break;
  }
}

function findClosestLonLatItem<T extends { lon: number; lat: number }>(
  items: readonly T[],
  cam: { lonLatToScreen(lon: number, lat: number): [number, number] },
  anchorX: number,
  anchorY: number,
  maxDistPx: number,
): T | null {
  let best: T | null = null;
  let bestDist = maxDistPx;
  for (const item of items) {
    const [fx, fy] = cam.lonLatToScreen(item.lon, item.lat);
    const d = Math.hypot(fx - anchorX, fy - anchorY);
    if (d <= bestDist) {
      bestDist = d;
      best = item;
    }
  }
  return best;
}

function collectA11yCandidates(self: MapViewportView, kind: string): MapA11yFeature[] {
  const candidates: MapA11yFeature[] = [];
  for (const group of self.a11yGroups) {
    if (kind === 'realm') {
      if (group.realm) candidates.push(group.realm);
      continue;
    }
    if (kind === 'rural-site') {
      candidates.push(...(group.ruralSites ?? []));
      continue;
    }
    for (const cityNode of group.cities) {
      if (kind === 'city') candidates.push(cityNode.feature);
      else if (kind === 'ward') candidates.push(...cityNode.wards);
      else if (kind === 'landmark') candidates.push(...cityNode.landmarks);
    }
  }
  return candidates;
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
  if (!hit) {
    // During an in-flight camera jump (before the worker posts fresh visibleSymbols for the new
    // camera), allow direct clicking of always-rendered capital stars projected at the new camera.
    if (typeof r.hasFreshVisibleSymbols === 'function' && !r.hasFreshVisibleSymbols()) {
      const cityLabelsVisible =
        r.getStyle().layers.find((l) => l.id === 'city-labels')?.visible !== false;
      if (cityLabelsVisible) {
        const capitals = collectA11yCandidates(self, 'city').filter(
          (f) => f.kind === 'city' && f.tierLabel === 'Capital',
        );
        const cap = findClosestLonLatItem(capitals, r.camera, sx, sy, 12 + Math.max(0, extraPadPx));
        if (cap) return { kind: 'a11y', feature: cap };
      }
    }
    return null;
  }

  const cam = r.camera;
  if (hit.kind === 'natural-landmark') {
    const bestNl = findClosestLonLatItem(
      self.props.store.summary?.naturalLandmarks ?? [],
      cam,
      hit.anchorScreenX,
      hit.anchorScreenY,
      10,
    );
    return bestNl ? { kind: 'natural-landmark', landmark: bestNl } : null;
  }
  if (hit.kind === 'volcano') {
    const bestV = findClosestLonLatItem(
      self.props.store.summary?.volcanoes ?? [],
      cam,
      hit.anchorScreenX,
      hit.anchorScreenY,
      10,
    );
    return bestV ? { kind: 'volcano', volcano: bestV } : null;
  }

  let best = findClosestLonLatItem(
    collectA11yCandidates(self, hit.kind),
    cam,
    hit.anchorScreenX,
    hit.anchorScreenY,
    8,
  );
  // Street-level rural-site micro-labels (z >= 14, emitted as ward-tier micro labels ~0.55*R south of site center)
  if (!best && hit.kind === 'ward') {
    const cosLat = Math.max(0.1, Math.cos((hit.lat * Math.PI) / 180));
    const pxPerMeter = (512 * 2 ** cam.zoom) / (2 * Math.PI * 6_371_008.8 * cosLat);
    const ruralSnapPx = Math.max(64, Math.min(320, pxPerMeter * 340));
    best = findClosestLonLatItem(
      collectA11yCandidates(self, 'rural-site'),
      cam,
      hit.anchorScreenX,
      hit.anchorScreenY,
      ruralSnapPx,
    );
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
