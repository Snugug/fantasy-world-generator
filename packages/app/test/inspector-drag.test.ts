import { describe, expect, it } from 'vitest';
import {
  DOCK_INSET_PX,
  DRAG_THRESHOLD_PX,
  KEYBOARD_FAST_STEP_PX,
  KEYBOARD_STEP_PX,
  TOUCH_DRAG_THRESHOLD_PX,
  clampPosition,
  describeDragDestination,
  dockPosition,
  exceedsDragThreshold,
  resolveInspectorTabWrap,
  stepPosition,
} from '../src/lib/inspector-drag.js';

const PANEL = { width: 360, height: 280 };
const VIEWPORT = { width: 1200, height: 800 };

describe('inspector-drag geometry helpers', () => {
  it('detects drag threshold accurately for axis-aligned and diagonal motion', () => {
    expect(exceedsDragThreshold(100, 100, 103, 100)).toBe(false);
    expect(exceedsDragThreshold(100, 100, 104, 100)).toBe(true);
    expect(exceedsDragThreshold(100, 100, 102, 102)).toBe(false);
    expect(exceedsDragThreshold(100, 100, 103, 103)).toBe(true);
    expect(DRAG_THRESHOLD_PX).toBe(4);
    expect(TOUCH_DRAG_THRESHOLD_PX).toBe(12);
    expect(exceedsDragThreshold(100, 100, 104, 104, TOUCH_DRAG_THRESHOLD_PX)).toBe(false);
    expect(exceedsDragThreshold(100, 100, 112, 100, TOUCH_DRAG_THRESHOLD_PX)).toBe(true);
  });

  it('clamps positions within viewport bounds and handles oversized panels', () => {
    expect(clampPosition({ left: 200.4, top: 149.6 }, PANEL, VIEWPORT)).toEqual({
      left: 200,
      top: 150,
    });
    expect(clampPosition({ left: -50, top: -20 }, PANEL, VIEWPORT)).toEqual({
      left: 0,
      top: 0,
    });
    expect(clampPosition({ left: 1100, top: 700 }, PANEL, VIEWPORT)).toEqual({
      left: 840,
      top: 520,
    });
    expect(clampPosition({ left: 4, top: 4 }, PANEL, { ...VIEWPORT, inset: 12 })).toEqual({
      left: 12,
      top: 12,
    });
    expect(
      clampPosition({ left: 50, top: 50 }, { width: 420, height: 320 }, { width: 320, height: 240, inset: 8 }),
    ).toEqual({
      left: 8,
      top: 8,
    });
  });

  it('steps in all directions, supports fast steps, and detects edge limits', () => {
    const start = { left: 400, top: 300 };
    expect(stepPosition(start, 'up', KEYBOARD_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 400, top: 276 },
      moved: true,
    });
    expect(stepPosition(start, 'down', KEYBOARD_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 400, top: 324 },
      moved: true,
    });
    expect(stepPosition(start, 'left', KEYBOARD_FAST_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 320, top: 300 },
      moved: true,
    });
    expect(stepPosition(start, 'right', KEYBOARD_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 424, top: 300 },
      moved: true,
    });

    expect(stepPosition({ left: 0, top: 0 }, 'left', KEYBOARD_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 0, top: 0 },
      moved: false,
    });
    expect(stepPosition({ left: 840, top: 520 }, 'down', KEYBOARD_STEP_PX, PANEL, VIEWPORT)).toEqual({
      pos: { left: 840, top: 520 },
      moved: false,
    });
  });

  it('docks to viewport edges while preserving perpendicular coordinate and clamping narrow viewports', () => {
    const current = { left: 310, top: 210 };
    expect(dockPosition(current, 'top', PANEL, VIEWPORT)).toEqual({
      left: 310,
      top: DOCK_INSET_PX,
    });
    expect(dockPosition(current, 'bottom', PANEL, VIEWPORT)).toEqual({
      left: 310,
      top: VIEWPORT.height - PANEL.height - DOCK_INSET_PX,
    });
    expect(dockPosition(current, 'left', PANEL, VIEWPORT)).toEqual({
      left: DOCK_INSET_PX,
      top: 210,
    });
    expect(dockPosition(current, 'right', PANEL, VIEWPORT)).toEqual({
      left: VIEWPORT.width - PANEL.width - DOCK_INSET_PX,
      top: 210,
    });

    expect(
      dockPosition({ left: 20, top: 20 }, 'right', { width: 360, height: 280 }, { width: 320, height: 500 }),
    ).toEqual({
      left: 0,
      top: 20,
    });
  });

  it('describes destinations across the 3x3 viewport grid without raw coordinates', () => {
    expect(describeDragDestination({ left: 20, top: 20 }, PANEL, VIEWPORT)).toBe('top-left');
    expect(describeDragDestination({ left: 420, top: 20 }, PANEL, VIEWPORT)).toBe('top');
    expect(describeDragDestination({ left: 820, top: 20 }, PANEL, VIEWPORT)).toBe('top-right');
    expect(describeDragDestination({ left: 20, top: 260 }, PANEL, VIEWPORT)).toBe('left');
    expect(describeDragDestination({ left: 420, top: 260 }, PANEL, VIEWPORT)).toBe('center');
    expect(describeDragDestination({ left: 820, top: 260 }, PANEL, VIEWPORT)).toBe('right');
    expect(describeDragDestination({ left: 20, top: 500 }, PANEL, VIEWPORT)).toBe('bottom-left');
    expect(describeDragDestination({ left: 420, top: 500 }, PANEL, VIEWPORT)).toBe('bottom');
    expect(describeDragDestination({ left: 820, top: 500 }, PANEL, VIEWPORT)).toBe('bottom-right');
  });

  it('wraps Tab and Shift+Tab at inspector focus boundaries without hijacking interior stops', () => {
    const items = ['move', 'close', 'body', 'crumb', 'ward'] as const;

    expect(resolveInspectorTabWrap(items, 'ward', false)).toBe('move');
    expect(resolveInspectorTabWrap(items, 'move', true)).toBe('ward');

    expect(resolveInspectorTabWrap(items, 'move', false)).toBeNull();
    expect(resolveInspectorTabWrap(items, 'close', false)).toBeNull();
    expect(resolveInspectorTabWrap(items, 'close', true)).toBeNull();
    expect(resolveInspectorTabWrap(items, 'body', false)).toBeNull();
    expect(resolveInspectorTabWrap(items, 'body', true)).toBeNull();
    expect(resolveInspectorTabWrap(items, 'ward', true)).toBeNull();

    expect(resolveInspectorTabWrap([], 'move', false)).toBeNull();
    expect(resolveInspectorTabWrap(items, null, false)).toBeNull();
    expect(resolveInspectorTabWrap(['only'], 'only', false)).toBe('only');
    expect(resolveInspectorTabWrap(['only'], 'only', true)).toBe('only');
  });
});
