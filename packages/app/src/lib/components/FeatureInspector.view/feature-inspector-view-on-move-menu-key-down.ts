// `featureInspectorViewCurrentBoxMetrics`, `featureInspectorViewStepFromCurrent`, `featureInspectorViewStartPointerDrag`, `featureInspectorViewOnPointerMove`, `featureInspectorViewEndPointerDrag`, `featureInspectorViewOnHandleClick` and what goes with them.
import {
  clampPosition,
  describeDragDestination,
  DRAG_THRESHOLD_PX,
  exceedsDragThreshold,
  getInspectorTabbables,
  KEYBOARD_FAST_STEP_PX,
  KEYBOARD_STEP_PX,
  type MoveDirection,
  type Point,
  resolveInspectorTabWrap,
  stepPosition,
  TOUCH_DRAG_THRESHOLD_PX,
} from '../../inspector-drag.js';
import type { FeatureInspectorView } from './feature-inspector-view.svelte.js';

/** `FeatureInspectorView.currentBoxMetrics`. */
export function featureInspectorViewCurrentBoxMetrics(self: FeatureInspectorView) {
  if (!self.props.el) return null;
  const rect = self.props.el.getBoundingClientRect();
  return {
    current: self.props.customPos ?? { left: rect.left, top: rect.top },
    size: { width: self.props.el.offsetWidth, height: self.props.el.offsetHeight },
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}

/** `FeatureInspectorView.stepFromCurrent`. */
export function featureInspectorViewStepFromCurrent(self: FeatureInspectorView, direction: MoveDirection, stepPx: number): void {
  const metrics = self.currentBoxMetrics();
  if (!metrics) return;
  const result = stepPosition(metrics.current, direction, stepPx, metrics.size, metrics.viewport);
  if (result.moved || self.props.customPos !== null) {
    self.props.onPositionChange?.(result.pos);
  }
  const edgeLabel: Record<MoveDirection, string> = {
    up: 'top',
    down: 'bottom',
    left: 'left',
    right: 'right',
  };
  self.props.onAnnounceMove?.(
    result.moved ? `Inspector moved ${direction}` : `Inspector at ${edgeLabel[direction]} edge`,
  );
}

/** `FeatureInspectorView.startPointerDrag`. */
export function featureInspectorViewStartPointerDrag(self: FeatureInspectorView, event: PointerEvent): void {
  if (!self.dragReady || event.button !== 0 || !self.props.el || !self.handleEl) return;

  const rect = self.props.el.getBoundingClientRect();
  try {
    self.handleEl.setPointerCapture(event.pointerId);
  } catch {
    // Synthetic pointer events without an active pointer id continue without capture.
  }

  self.activeDrag = {
    pointerId: event.pointerId,
    captureTarget: self.handleEl,
    fromHandle: true,
    startX: event.clientX,
    startY: event.clientY,
    originLeft: rect.left,
    originTop: rect.top,
    baseLeft: rect.left,
    baseTop: rect.top,
    currentLeft: rect.left,
    currentTop: rect.top,
    width: self.props.el.offsetWidth,
    height: self.props.el.offsetHeight,
    vpWidth: window.innerWidth,
    vpHeight: window.innerHeight,
    moved: false,
  };
}

/** `FeatureInspectorView.onPointerMove`. */
export function featureInspectorViewOnPointerMove(self: FeatureInspectorView, event: PointerEvent): void {
  if (!self.activeDrag || event.pointerId !== self.activeDrag.pointerId || !self.props.el) return;
  if (!self.activeDrag.moved) {
    const dragThreshold =
      event.pointerType === 'mouse' ? DRAG_THRESHOLD_PX : TOUCH_DRAG_THRESHOLD_PX;
    if (
      !exceedsDragThreshold(
        self.activeDrag.startX,
        self.activeDrag.startY,
        event.clientX,
        event.clientY,
        dragThreshold,
      )
    ) {
      return;
    }
    self.activeDrag.moved = true;
    if (self.moveMenuEl?.matches(':popover-open')) {
      self.moveMenuEl.hidePopover();
    }
    const clampedOrigin = clampPosition(
      { left: self.activeDrag.originLeft, top: self.activeDrag.originTop },
      { width: self.activeDrag.width, height: self.activeDrag.height },
      { width: self.activeDrag.vpWidth, height: self.activeDrag.vpHeight },
    );
    self.activeDrag.baseLeft = clampedOrigin.left;
    self.activeDrag.baseTop = clampedOrigin.top;
    self.dragging = true;
    self.props.onPositionChange?.(clampedOrigin);
  }

  const next = clampPosition(
    {
      left: self.activeDrag.originLeft + (event.clientX - self.activeDrag.startX),
      top: self.activeDrag.originTop + (event.clientY - self.activeDrag.startY),
    },
    { width: self.activeDrag.width, height: self.activeDrag.height },
    { width: self.activeDrag.vpWidth, height: self.activeDrag.vpHeight },
  );
  self.activeDrag.currentLeft = next.left;
  self.activeDrag.currentTop = next.top;
  self.props.el.style.transform = `translate3d(${next.left - self.activeDrag.baseLeft}px, ${next.top - self.activeDrag.baseTop}px, 0)`;
}

/** `FeatureInspectorView.endPointerDrag`. */
export function featureInspectorViewEndPointerDrag(self: FeatureInspectorView, event: PointerEvent): void {
  if (!self.activeDrag || event.pointerId !== self.activeDrag.pointerId) return;
  const drag = self.activeDrag;
  self.activeDrag = null;
  try {
    if (drag.captureTarget.hasPointerCapture(drag.pointerId)) {
      drag.captureTarget.releasePointerCapture(drag.pointerId);
    }
  } catch {
    // Ignore if capture was already released.
  }

  if (!drag.moved) return;

  if (self.props.el) self.props.el.style.transform = '';
  self.dragging = false;
  const finalPos: Point = { left: drag.currentLeft, top: drag.currentTop };
  self.props.onPositionChange?.(finalPos);

  if (drag.fromHandle) {
    self.suppressNextHandleClick = true;
    if (self.suppressResetTimer !== null) clearTimeout(self.suppressResetTimer);
    self.suppressResetTimer = setTimeout(() => {
      self.suppressNextHandleClick = false;
      self.suppressResetTimer = null;
    }, 0);
  }

  const region = describeDragDestination(
    finalPos,
    { width: drag.width, height: drag.height },
    { width: drag.vpWidth, height: drag.vpHeight },
  );
  self.props.onAnnounceMove?.(`Inspector moved to ${region}`);
}

/** `FeatureInspectorView.onHandleClick`. */
export function featureInspectorViewOnHandleClick(self: FeatureInspectorView, event: MouseEvent): void {
  if (self.suppressNextHandleClick) {
    self.suppressNextHandleClick = false;
    if (self.suppressResetTimer !== null) {
      clearTimeout(self.suppressResetTimer);
      self.suppressResetTimer = null;
    }
    event.preventDefault();
    event.stopPropagation();
    return;
  }

  self.enterMenuOnOpen = event.detail === 0;
  if (!('commandForElement' in HTMLButtonElement.prototype) && self.moveMenuEl) {
    if (self.moveMenuEl.matches(':popover-open')) {
      self.moveMenuEl.hidePopover();
    } else {
      try {
        (self.moveMenuEl as HTMLElement & { showPopover(opts?: { source?: HTMLElement }): void }).showPopover(
          self.handleEl ? { source: self.handleEl } : undefined,
        );
      } catch {
        self.moveMenuEl.showPopover();
      }
    }
  }
}

/** `FeatureInspectorView.onHandleKeyDown`. */
export function featureInspectorViewOnHandleKeyDown(self: FeatureInspectorView, event: KeyboardEvent): void {
  if (self.moveMenuOpen) return;
  const arrowDir: Record<string, MoveDirection> = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
  };
  const dir = arrowDir[event.key];
  if (dir) {
    event.preventDefault();
    event.stopPropagation();
    self.stepFromCurrent(dir, event.shiftKey ? KEYBOARD_FAST_STEP_PX : KEYBOARD_STEP_PX);
    return;
  }
  if (event.key === 'Home' && self.repositioned) {
    event.preventDefault();
    event.stopPropagation();
    self.resetToAnchored();
    return;
  }
  if (event.key === 'Enter' || event.key === ' ') {
    self.enterMenuOnOpen = true;
  }
}

/** `FeatureInspectorView.positionMoveMenuFallback`. */
export function featureInspectorViewPositionMoveMenuFallback(self: FeatureInspectorView): void {
  if (!self.moveMenuEl || !self.handleEl || CSS.supports('position-area', 'block-end')) return;
  const triggerRect = self.handleEl.getBoundingClientRect();
  const clamped = clampPosition(
    { left: triggerRect.left, top: triggerRect.bottom + 4 },
    { width: self.moveMenuEl.offsetWidth, height: self.moveMenuEl.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight, inset: 8 },
  );
  self.moveMenuEl.style.left = `${clamped.left}px`;
  self.moveMenuEl.style.top = `${clamped.top}px`;
}

/** `FeatureInspectorView.onMoveMenuToggle`. */
export function featureInspectorViewOnMoveMenuToggle(self: FeatureInspectorView, event: ToggleEvent): void {
  self.moveMenuOpen = event.newState === 'open';
  if (self.moveMenuOpen) {
    self.positionMoveMenuFallback();
    if (self.enterMenuOnOpen) {
      self.enterMenuOnOpen = false;
      self.moveMenuGroupEl
        ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
        ?.focus({ preventScroll: true });
    } else {
      self.handleEl?.focus({ preventScroll: true });
    }
  } else {
    self.enterMenuOnOpen = false;
  }
}

/** `FeatureInspectorView.handleAsideKeyDown`. */
export function featureInspectorViewHandleAsideKeyDown(self: FeatureInspectorView, event: KeyboardEvent): void {
  if (event.key === 'Escape' && self.moveMenuOpen) {
    event.preventDefault();
    event.stopPropagation();
    self.closeMoveMenuAndFocusHandle();
    return;
  }
  if (
    event.key === 'Tab' &&
    !self.moveMenuOpen &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    self.props.el
  ) {
    const wrap = resolveInspectorTabWrap(
      getInspectorTabbables(self.props.el),
      document.activeElement as HTMLElement | null,
      event.shiftKey,
    );
    if (wrap) {
      event.preventDefault();
      event.stopPropagation();
      wrap.focus({ preventScroll: true });
      return;
    }
  }
  self.props.onkeydown?.(event);
}

/** `FeatureInspectorView.onMoveMenuKeyDown`. */
export function featureInspectorViewOnMoveMenuKeyDown(self: FeatureInspectorView, event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    self.closeMoveMenuAndFocusHandle();
    return;
  }
  if (event.key === 'Tab') {
    if (self.moveMenuEl?.matches(':popover-open')) {
      self.moveMenuEl.hidePopover();
    }
    return;
  }

  const supportsFocusgroup = 'focusGroup' in HTMLElement.prototype;
  const isNavKey =
    event.key === 'Home' ||
    event.key === 'End' ||
    (!supportsFocusgroup && (event.key === 'ArrowDown' || event.key === 'ArrowUp'));
  if (!isNavKey || !self.moveMenuGroupEl) return;

  const items = [...self.moveMenuGroupEl.querySelectorAll<HTMLButtonElement>('button')].filter(
    (btn) => !btn.disabled && btn.getAttribute('aria-disabled') !== 'true',
  );
  if (items.length === 0) return;

  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex = 0;
  if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = items.length - 1;
  else if (currentIndex < 0) nextIndex = 0;
  else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
  else nextIndex = (currentIndex + 1) % items.length;

  event.preventDefault();
  event.stopPropagation();
  items[nextIndex]!.focus({ preventScroll: true });
}
