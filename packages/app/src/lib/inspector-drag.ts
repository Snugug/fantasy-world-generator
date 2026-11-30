export interface Point {
  left: number;
  top: number;
}

export interface RectSize {
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
  inset?: number;
}

export type MoveDirection = 'up' | 'down' | 'left' | 'right';
export type DockEdge = 'top' | 'bottom' | 'left' | 'right';

export const DRAG_THRESHOLD_PX = 4;
export const KEYBOARD_STEP_PX = 24;
export const KEYBOARD_FAST_STEP_PX = 80;
export const DOCK_INSET_PX = 12;

/** Returns true once pointer movement reaches or exceeds the drag threshold. */
export function exceedsDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  threshold = DRAG_THRESHOLD_PX,
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) >= threshold;
}

/** Clamps a floating panel's top-left corner inside the viewport bounds. */
export function clampPosition(
  pos: Point,
  size: RectSize,
  viewport: ViewportBounds,
): Point {
  const inset = Math.max(0, viewport.inset ?? 0);
  const maxLeft = Math.max(inset, viewport.width - size.width - inset);
  const maxTop = Math.max(inset, viewport.height - size.height - inset);
  return {
    left: Math.round(Math.max(inset, Math.min(pos.left, maxLeft))),
    top: Math.round(Math.max(inset, Math.min(pos.top, maxTop))),
  };
}

/** Steps the panel position along a cardinal direction and reports whether it moved. */
export function stepPosition(
  current: Point,
  direction: MoveDirection,
  stepPx: number,
  size: RectSize,
  viewport: ViewportBounds,
): { pos: Point; moved: boolean } {
  const currentClamped = clampPosition(current, size, viewport);
  const delta = {
    left: direction === 'left' ? -stepPx : direction === 'right' ? stepPx : 0,
    top: direction === 'up' ? -stepPx : direction === 'down' ? stepPx : 0,
  };
  const pos = clampPosition(
    {
      left: currentClamped.left + delta.left,
      top: currentClamped.top + delta.top,
    },
    size,
    viewport,
  );
  return {
    pos,
    moved: pos.left !== currentClamped.left || pos.top !== currentClamped.top,
  };
}

/** Docks the panel to a viewport edge while preserving its perpendicular axis. */
export function dockPosition(
  current: Point,
  edge: DockEdge,
  size: RectSize,
  viewport: ViewportBounds,
  inset = DOCK_INSET_PX,
): Point {
  const clampedInset = Math.max(0, inset);
  const target: Point = {
    left:
      edge === 'left'
        ? clampedInset
        : edge === 'right'
          ? viewport.width - size.width - clampedInset
          : current.left,
    top:
      edge === 'top'
        ? clampedInset
        : edge === 'bottom'
          ? viewport.height - size.height - clampedInset
          : current.top,
  };
  return clampPosition(target, size, { width: viewport.width, height: viewport.height, inset: 0 });
}

/** Classifies a position into a descriptive viewport region for screen-reader feedback. */
export function describeDragDestination(
  pos: Point,
  size: RectSize,
  viewport: ViewportBounds,
): string {
  const safeW = Math.max(1, viewport.width);
  const safeH = Math.max(1, viewport.height);
  const cx = pos.left + size.width / 2;
  const cy = pos.top + size.height / 2;

  const horizontal = cx < safeW / 3 ? 'left' : cx > (safeW * 2) / 3 ? 'right' : 'center';
  const vertical = cy < safeH / 3 ? 'top' : cy > (safeH * 2) / 3 ? 'bottom' : 'center';

  if (vertical === 'center' && horizontal === 'center') return 'center';
  if (vertical === 'center') return horizontal;
  if (horizontal === 'center') return vertical;
  return `${vertical}-${horizontal}`;
}
