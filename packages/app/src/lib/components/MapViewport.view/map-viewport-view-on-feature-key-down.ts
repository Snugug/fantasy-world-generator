// `mapViewportViewCloseFinderDismissed`, `mapViewportViewOnFinderSelect`, `mapViewportViewOnSelectionChange`, `mapViewportViewOnFeatureKeyDown`, `mapViewportViewRestoreFocusFromInspector`, `mapViewportViewOnShellFocusOut` and what goes with them.
import { tick } from 'svelte';
import { getLayerFeatures, getLayerForFeature, type MapA11yFeature } from '../../map-a11y/model.js';
import type { WorldStudioStore } from '../../worldStore.svelte.js';
import type { MapViewportView } from './map-viewport-view.svelte.js';

/** `MapViewportView.closeFinderDismissed`. */
export function mapViewportViewCloseFinderDismissed(self: MapViewportView) {
  self.finderOpen = false;
  const prevLayer = self.finderPreLayer;
  const prevFeature = self.finderPreFeature;
  const prevCamera = self.finderPreCamera;
  const didPreview = self.finderDidPreview;
  const returnEl = self.finderReturnFocusEl;
  self.finderPreLayer = null;
  self.finderPreFeature = null;
  self.finderPreCamera = null;
  self.finderDidPreview = false;
  self.finderReturnFocusEl = null;

  if (didPreview && prevCamera) {
    self.props.store.restoreCameraView(prevCamera.lon, prevCamera.lat, prevCamera.zoom);
  }

  if (prevLayer === null) {
    self.activeLayer = null;
    self.props.store.clearFocusedFeature();
  } else if (prevFeature) {
    self.activeLayer = prevLayer;
    self.props.store.focusedFeature = prevFeature;
    self.schedulePaint();
  }

  const target = returnEl && returnEl.isConnected ? returnEl : self.canvasEl;
  target?.focus({ preventScroll: true });
}

/** `MapViewportView.onFinderSelect`. */
export function mapViewportViewOnFinderSelect(self: MapViewportView, feature: MapA11yFeature) {
  self.finderOpen = false;
  self.finderPreLayer = null;
  self.finderPreFeature = null;
  self.finderPreCamera = null;
  self.finderDidPreview = false;
  self.finderReturnFocusEl = null;
  self.lastMatchedSelectionKey = '';
  const targetLayer = getLayerForFeature(feature);
  self.activeLayer = targetLayer;
  if (feature.kind === 'rural-site') {
    self.props.store.activateMapFeature(feature);
  } else {
    self.props.store.focusMapFeature(feature);
  }
  const btn = self.findFeatureButton(feature.id);
  if (btn) {
    self.suppressNextFocusFromSelectionId = feature.id;
    btn.focus({ preventScroll: true });
    if (self.suppressNextFocusFromSelectionId === feature.id) {
      self.suppressNextFocusFromSelectionId = null;
    }
    if (document.activeElement !== btn) {
      queueMicrotask(() => {
        if (self.finderOpen || self.props.store.focusedFeature?.id !== feature.id) return;
        self.activeLayer = targetLayer;
        self.suppressNextFocusFromSelectionId = feature.id;
        btn.focus({ preventScroll: true });
        if (self.suppressNextFocusFromSelectionId === feature.id) {
          self.suppressNextFocusFromSelectionId = null;
        }
      });
    }
  } else {
    self.canvasEl?.focus({ preventScroll: true });
  }
}

/** `MapViewportView.onSelectionChange`. */
export function mapViewportViewOnSelectionChange(self: MapViewportView) {
  if (!self.navEl) return;
  const sel = document.getSelection();
  const node = sel?.anchorNode;
  if (!sel || !node || sel.isCollapsed || !sel.toString().trim()) {
    self.lastMatchedSelectionKey = '';
    return;
  }
  const el = node instanceof Element ? node : node.parentElement;
  const btn = el?.closest?.('[data-map-feature-id]') as HTMLElement | null;
  if (!btn || !self.navEl.contains(btn)) {
    self.lastMatchedSelectionKey = '';
    return;
  }
  const feature = self.featureById.get(btn.dataset.mapFeatureId ?? '');
  if (!feature) return;
  const selKey = `${feature.id}|${sel.toString()}|${sel.anchorOffset}|${sel.focusOffset}`;
  if (selKey === self.lastMatchedSelectionKey) return;
  self.lastMatchedSelectionKey = selKey;
  self.activeLayer = getLayerForFeature(feature);
  self.props.store.focusMapFeature(feature);
  if (document.activeElement !== btn) {
    self.suppressNextFocusFromSelectionId = feature.id;
    btn.focus({ preventScroll: true });
    if (self.suppressNextFocusFromSelectionId === feature.id) {
      self.suppressNextFocusFromSelectionId = null;
    }
  }
}

/** `MapViewportView.onFeatureKeyDown`. */
export function mapViewportViewOnFeatureKeyDown(self: MapViewportView, e: KeyboardEvent, feature: MapA11yFeature) {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const layer = self.activeLayer ?? getLayerForFeature(feature);
  // With the inspector open on this feature: Escape closes it and nothing else (focus and layer
  // stay), and Tab moves into it (owner, 2026-11-25: the popup must be reachable and closable
  // without losing the place on the map).
  if (self.props.store.inspectorShown && e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    self.props.store.closeInspector();
    return;
  }
  // Space shows the item's details, or hides them if they are showing (owner, 2026-11-25: a
  // closed popup needs a way back; letters are taken by jump-to-name).
  if (e.key === ' ') {
    e.preventDefault();
    e.stopPropagation();
    if (self.props.store.inspectorShown) self.props.store.closeInspector();
    else self.props.store.inspectPlace(feature.lon, feature.lat, feature);
    return;
  }
  if (self.props.store.inspected && e.key === 'Tab' && !e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    self.inspector?.enter(e.currentTarget as HTMLElement);
    return;
  }
  const siblings = getLayerFeatures(self.a11yGroups, layer);
  if (siblings.length === 0) return;
  const idx = siblings.findIndex((f) => f.id === feature.id);
  const currentIdx = idx >= 0 ? idx : 0;

  switch (e.key) {
    case 'ArrowRight':
    case 'ArrowDown': {
      e.preventDefault();
      e.stopPropagation();
      const next = siblings[(currentIdx + 1) % siblings.length];
      if (next) self.focusFeatureButtonById(next.id);
      return;
    }
    case 'ArrowLeft':
    case 'ArrowUp': {
      e.preventDefault();
      e.stopPropagation();
      const prev = siblings[(currentIdx - 1 + siblings.length) % siblings.length];
      if (prev) self.focusFeatureButtonById(prev.id);
      return;
    }
    case 'Home': {
      e.preventDefault();
      e.stopPropagation();
      const first = siblings[0];
      if (first) self.focusFeatureButtonById(first.id);
      return;
    }
    case 'End': {
      e.preventDefault();
      e.stopPropagation();
      const last = siblings[siblings.length - 1];
      if (last) self.focusFeatureButtonById(last.id);
      return;
    }
    case 'Escape': {
      e.preventDefault();
      e.stopPropagation();
      self.stepUpOneLayer(feature);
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
        self.focusFeatureButtonById(cand.id);
        return;
      }
    }
  }
}

/** The map feature a place shown in the inspector is, when it is one the keyboard can reach on the map. */
export function mapViewportViewInspectedFeature(
  self: MapViewportView,
  inspected: WorldStudioStore['inspected'],
): MapA11yFeature | null {
  if (!inspected) return null;
  const id =
    inspected.feature?.id ?? (inspected.territory?.kind === 'realm' ? `realm-${inspected.territory.id}` : null);
  if (!id) return null;
  return self.featureById.get(id) ?? inspected.feature ?? null;
}

/**
 * Puts keyboard focus on `feature` on the map, at its own depth (its layer), without moving the map
 * or reopening the inspector. Resolves false when the map has no element for it.
 */
export async function mapViewportViewFocusFeatureInPlace(
  self: MapViewportView,
  feature: MapA11yFeature,
): Promise<boolean> {
  self.activeLayer = getLayerForFeature(feature);
  let btn = self.findFeatureButton(feature.id);
  if (!btn) {
    await tick();
    btn = self.findFeatureButton(feature.id);
  }
  if (!btn) return false;
  if (document.activeElement !== btn) {
    self.props.store.suppressNextFocusCenterId = feature.id;
    btn.focus({ preventScroll: true });
    if (document.activeElement !== btn) self.props.store.consumeSuppressFocusCenter('');
  }
  return true;
}

/**
 * Focus comes back from the inspector to the map: to the item the inspector was showing, at its depth
 * on the map, however the inspector was opened (owner, 2026-12-01); else to the map element focus
 * entered the inspector from; else to the map as a whole. The map does not move and the inspector
 * does not reopen.
 */
export async function mapViewportViewRestoreFocusFromInspector(
  self: MapViewportView,
  from: HTMLElement | null,
  inspected: WorldStudioStore['inspected'],
) {
  const feature = mapViewportViewInspectedFeature(self, inspected);
  if (feature && (await mapViewportViewFocusFeatureInPlace(self, feature))) return;
  const id = from?.dataset.mapFeatureId;
  if (from?.isConnected && id) {
    self.props.store.suppressNextFocusCenterId = id;
    from.focus({ preventScroll: true });
    return;
  }
  self.canvasEl?.focus({ preventScroll: true });
}

/** `MapViewportView.onShellFocusOut`. */
export function mapViewportViewOnShellFocusOut(self: MapViewportView, e: FocusEvent) {
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('[data-testid="map-location-finder"]')) {
    return;
  }
  // Focus moving on to something else in the map (into the inspector, or within it) has not left it.
  const next = e.relatedTarget as Node | null;
  if (next && self.shellEl?.contains(next)) return;
  queueMicrotask(() => {
    if (self.finderOpen) return;
    const active = document.activeElement;
    if (active && self.shellEl?.contains(active)) return;
    self.activeLayer = null;
    self.props.store.clearFocusedFeature();
  });
}

/** `MapViewportView.capturePinchBaseline`. */
export function mapViewportViewCapturePinchBaseline(self: MapViewportView) {
  const pts = Array.from(self.activePointers.values());
  if (pts.length >= 2) {
    const p1 = pts[0]!;
    const p2 = pts[1]!;
    self.prevPinchMid = {
      x: (p1.x + p2.x) * 0.5,
      y: (p1.y + p2.y) * 0.5,
    };
    self.prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  } else {
    self.prevPinchMid = null;
    self.prevPinchDist = 0;
  }
}
