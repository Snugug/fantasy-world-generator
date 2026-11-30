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
      self.hoveredLabel = self.findClickableLabelAt(sx, sy);
      if (!self.hadMultiTouch && totalDist < 6) {
        if (e.target === self.canvasEl) {
          self.activeLayer = null;
          self.props.store.clearFocusedFeature();
          // Clicking any drawn label (realm, city, ward, landmark) inspects that feature directly.
          const clickedFeature = self.hoveredLabel;
          if (clickedFeature) {
            self.props.store.cursorLon = clickedFeature.lon;
            self.props.store.cursorLat = clickedFeature.lat;
            self.props.store.inspectAt(clickedFeature.lon, clickedFeature.lat);
            self.props.store.inspectPlace(clickedFeature.lon, clickedFeature.lat, clickedFeature);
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
  self.hoveredLabel = self.findClickableLabelAt(sx, sy);
  self.props.store.cursorLon = lon;
  self.props.store.cursorLat = lat;
  self.props.store.inspectAt(lon, lat);
  self.schedulePaint();
}
