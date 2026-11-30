// `mapViewportViewReleasePointerIfCaptured`, `mapViewportViewOnPointerUp`, `mapViewportViewOnPointerCancel`, `mapViewportViewOnWheel`, `createMapViewportView`.
import type { MapViewportView } from './map-viewport-view.svelte.js';

/** `MapViewportView.releasePointerIfCaptured`. */
export function mapViewportViewReleasePointerIfCaptured(self: MapViewportView, pointerId: number) {
  if (!self.capturedPointers.has(pointerId)) return;
  self.capturedPointers.delete(pointerId);
  try {
    self.canvasEl.releasePointerCapture(pointerId);
  } catch {
    // Ignore synthetic events
  }
}

/** `MapViewportView.onPointerUp`. */
export function mapViewportViewOnPointerUp(self: MapViewportView, e: PointerEvent) {
  if (!self.activePointers.has(e.pointerId)) return;
  self.activePointers.delete(e.pointerId);
  self.releasePointerIfCaptured(e.pointerId);

  self.capturePinchBaseline();

  if (self.activePointers.size === 0) {
    self.isInteracting = false;
    const totalDist = Math.max(
      self.maxMoveDist,
      Math.hypot(e.clientX - self.downClientX, e.clientY - self.downClientY),
    );
    const r = self.props.store.getRenderer();
    if (r) {
      const rect = self.canvasEl.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const [lon, lat] = r.camera.screenToLonLat(sx, sy);
      const hitSym = self.findClickableSymbolAt(sx, sy);
      self.applyHoveredSymbol(hitSym);
      if (!self.hadMultiTouch && totalDist < 6) {
        if (e.target === self.canvasEl) {
          self.activeLayer = null;
          self.props.store.clearFocusedFeature();
          // Clicking any drawn label/icon (realm, city, ward, landmark, rural, natural) inspects it directly.
          if (hitSym?.kind === 'a11y') {
            const clickedFeature = hitSym.feature;
            self.props.store.cursorLon = clickedFeature.lon;
            self.props.store.cursorLat = clickedFeature.lat;
            self.props.store.inspectAt(clickedFeature.lon, clickedFeature.lat);
            self.props.store.inspectPlace(clickedFeature.lon, clickedFeature.lat, clickedFeature);
          } else if (hitSym?.kind === 'natural-landmark') {
            const clickedNatural = hitSym.landmark;
            self.props.store.cursorLon = clickedNatural.lon;
            self.props.store.cursorLat = clickedNatural.lat;
            self.props.store.inspectAt(clickedNatural.lon, clickedNatural.lat);
            self.props.store.inspectPlace(clickedNatural.lon, clickedNatural.lat, null, {
              forcedNaturalLandmarkId: clickedNatural.id,
            });
          } else if (hitSym?.kind === 'volcano') {
            const clickedVolcano = hitSym.volcano;
            self.props.store.cursorLon = clickedVolcano.lon;
            self.props.store.cursorLat = clickedVolcano.lat;
            self.props.store.inspectAt(clickedVolcano.lon, clickedVolcano.lat);
            self.props.store.inspectPlace(clickedVolcano.lon, clickedVolcano.lat, null, {
              forcedVolcanoId: clickedVolcano.id,
            });
          } else {
            self.props.store.cursorLon = lon;
            self.props.store.cursorLat = lat;
            self.props.store.inspectAt(lon, lat);
            self.props.store.inspectPlace(lon, lat);
          }
        }
      } else {
        self.props.store.cursorLon = lon;
        self.props.store.cursorLat = lat;
        self.props.store.inspectAt(lon, lat);
      }
    }
  }
}

/** `MapViewportView.onPointerCancel`. */
export function mapViewportViewOnPointerCancel(self: MapViewportView, e: PointerEvent) {
  self.activePointers.delete(e.pointerId);
  self.releasePointerIfCaptured(e.pointerId);
  self.capturePinchBaseline();
  if (self.activePointers.size === 0) {
    self.isInteracting = false;
  }
}

/** `MapViewportView.onWheel`. */
export function mapViewportViewOnWheel(self: MapViewportView, e: WheelEvent) {
  e.preventDefault();
  const r = self.props.store.getRenderer();
  if (!r) return;
  const rect = self.canvasEl.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const delta = -e.deltaY * 0.0022;
  self.lastMatchedSelectionKey = '';
  r.camera.zoomAtScreenPoint(delta, sx, sy);
  self.props.store.onCameraMoved();
  const [lon, lat] = r.camera.screenToLonLat(sx, sy);
  self.applyHoveredSymbol(self.findClickableSymbolAt(sx, sy));
  self.props.store.cursorLon = lon;
  self.props.store.cursorLat = lat;
  self.props.store.inspectAt(lon, lat);
  self.schedulePaint();
}
