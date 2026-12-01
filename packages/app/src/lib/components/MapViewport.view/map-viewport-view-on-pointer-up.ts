// `mapViewportViewOnWheel` and pointer handler re-exports for `MapViewportView`.
import type { MapViewportView } from './map-viewport-view.svelte.js';
export {
  mapViewportViewOnCanvasClick,
  mapViewportViewOnLostPointerCapture,
  mapViewportViewOnPointerCancel,
  mapViewportViewOnPointerDown,
  mapViewportViewOnPointerMove,
  mapViewportViewOnPointerUp,
  mapViewportViewReleasePointerIfCaptured,
  mapViewportViewResetPointers,
} from './map-viewport-view-pointer.js';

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
