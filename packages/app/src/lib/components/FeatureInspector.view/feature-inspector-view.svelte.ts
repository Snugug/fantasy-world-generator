// `FeatureInspectorView`.
import { clampPosition } from '../../inspector-drag.js';
import { FeatureInspectorViewState2 } from './feature-inspector-view-state2.svelte.js';

export class FeatureInspectorView extends FeatureInspectorViewState2 {
  constructor() {
    super();
    $effect(() => {
      this.dragReady = true;
      return () => {
        if (this.suppressResetTimer !== null) {
          clearTimeout(this.suppressResetTimer);
          this.suppressResetTimer = null;
        }
      };
    });

    // Fallback for browsers without native `focusgroup`: keep explicit menu roles only when unsupported.
    $effect(() => {
      void this.repositioned;
      if (!this.moveMenuGroupEl || 'focusGroup' in HTMLElement.prototype) return;
      this.moveMenuGroupEl.setAttribute('role', 'menu');
      for (const btn of this.moveMenuGroupEl.querySelectorAll('button')) {
        btn.setAttribute('role', 'menuitem');
      }
    });

    // Dismiss the move menu if the parent inspector closes.
    $effect(() => {
      if (!this.props.hit && !this.props.territory && this.moveMenuEl?.matches(':popover-open')) {
        this.moveMenuEl.hidePopover();
      }
    });

    // Re-clamp custom coordinates if the viewport or inspector dimensions change.
    $effect(() => {
      const pos = this.props.customPos;
      const card = this.props.el;
      if (!pos || !card || typeof window === 'undefined') return;

      const reclamp = () => {
        const clamped = clampPosition(
          pos,
          { width: card.offsetWidth, height: card.offsetHeight },
          { width: window.innerWidth, height: window.innerHeight },
        );
        if (clamped.left !== pos.left || clamped.top !== pos.top) {
          this.props.onPositionChange?.(clamped);
        }
      };

      reclamp();
      window.addEventListener('resize', reclamp);
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reclamp) : null;
      observer?.observe(card);
      return () => {
        window.removeEventListener('resize', reclamp);
        observer?.disconnect();
      };
    });

    $effect(() => {
      void this.subject.title;
      void this.subject.kind;
      if (this.bodyEl) this.bodyEl.scrollTop = 0;
    });
  }
}
