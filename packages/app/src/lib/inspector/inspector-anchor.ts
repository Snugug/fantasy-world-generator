export const ANCHOR_BOX_HALF_PX = 2;
export const ANCHOR_VIEWPORT_MARGIN_PX = 64;

export interface InspectorAnchorPlacement {
  left: number;
  top: number;
  visible: boolean;
}

/**
 * Computes the CSS pixel top-left and viewport visibility for `.inspect-anchor` (0.25rem = 4x4 CSS px).
 * Clamps the 4x4 marker strictly inside `[0..viewportWidth, 0..viewportHeight]` while visible so
 * `overflow: hidden` ancestors never clip the anchor box in WebKit/Blink.
 */
export function computeInspectorAnchor(
  screenPos: readonly [number, number] | null,
  viewportWidth: number,
  viewportHeight: number,
): InspectorAnchorPlacement | null {
  if (!screenPos) return null;
  const [x, y] = screenPos;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return { left: x - ANCHOR_BOX_HALF_PX, top: y - ANCHOR_BOX_HALF_PX, visible: true };
  }
  const visible =
    x >= -ANCHOR_VIEWPORT_MARGIN_PX &&
    x <= viewportWidth + ANCHOR_VIEWPORT_MARGIN_PX &&
    y >= -ANCHOR_VIEWPORT_MARGIN_PX &&
    y <= viewportHeight + ANCHOR_VIEWPORT_MARGIN_PX;
  const maxLeft = Math.max(0, viewportWidth - ANCHOR_BOX_HALF_PX * 2);
  const maxTop = Math.max(0, viewportHeight - ANCHOR_BOX_HALF_PX * 2);
  const left = Math.max(0, Math.min(maxLeft, x - ANCHOR_BOX_HALF_PX));
  const top = Math.max(0, Math.min(maxTop, y - ANCHOR_BOX_HALF_PX));
  return { left, top, visible };
}
