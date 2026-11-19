import { flushSync } from 'svelte';

export type PanelCorner = 'top-left' | 'top-right' | 'bottom-right';

export interface CornerPanelRefs {
  shellEl: HTMLElement | undefined;
  surfaceEl: HTMLElement | undefined;
  clipEl: HTMLElement | undefined;
  toggleBtnEl: HTMLElement | undefined;
  fadeEls: () => (HTMLElement | undefined)[];
}

function cornerClipInset(
  corner: PanelCorner,
  fullW: number,
  fullH: number,
  btnW: number,
  btnH: number,
): string {
  const dw = Math.max(0, fullW - btnW);
  const dh = Math.max(0, fullH - btnH);
  switch (corner) {
    case 'top-left':
      return `inset(0px ${dw}px ${dh}px 0px round 8px)`;
    case 'top-right':
      return `inset(0px 0px ${dh}px ${dw}px round 8px)`;
    case 'bottom-right':
      return `inset(${dh}px 0px 0px ${dw}px round 8px)`;
  }
}

function cancelAll(els: (HTMLElement | undefined)[]): void {
  for (const el of els) {
    el?.getAnimations().forEach((a) => a.cancel());
  }
}

export function createCornerPanelTransition(corner: PanelCorner) {
  let token = 0;
  let closing = false;

  return {
    get isClosing() {
      return closing;
    },
    toggle(
      next: boolean,
      refs: CornerPanelRefs,
      setOpen: (v: boolean) => void,
      setShowContent: (v: boolean) => void,
    ): void {
      const currentToken = ++token;
      const allEls = [refs.surfaceEl, refs.clipEl, ...refs.fadeEls()];
      cancelAll(allEls);

      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (
        reduced ||
        !refs.shellEl ||
        !refs.surfaceEl ||
        !refs.clipEl ||
        !refs.toggleBtnEl ||
        typeof refs.surfaceEl.animate !== 'function'
      ) {
        closing = false;
        setOpen(next);
        setShowContent(next);
        return;
      }

      if (next) {
        closing = false;
        const btnW = refs.toggleBtnEl.offsetWidth;
        const btnH = refs.toggleBtnEl.offsetHeight;
        flushSync(() => {
          setOpen(true);
          setShowContent(true);
        });
        const fullW = refs.shellEl.offsetWidth;
        const fullH = refs.shellEl.offsetHeight;

        refs.surfaceEl.animate(
          [
            { width: `${btnW}px`, height: `${btnH}px` },
            { width: `${fullW}px`, height: `${fullH}px` },
          ],
          { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
        refs.clipEl.animate(
          [
            { clipPath: cornerClipInset(corner, fullW, fullH, btnW, btnH) },
            { clipPath: 'inset(0px 0px 0px 0px round 8px)' },
          ],
          { duration: 200, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
        for (const el of refs.fadeEls()) {
          el?.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 170,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          });
        }
      } else {
        closing = true;
        const fullW = refs.shellEl.offsetWidth;
        const fullH = refs.shellEl.offsetHeight;
        const btnW = refs.toggleBtnEl.offsetWidth;
        const btnH = refs.toggleBtnEl.offsetHeight;
        flushSync(() => {
          setOpen(false);
        });

        const surfAnim = refs.surfaceEl.animate(
          [
            { width: `${fullW}px`, height: `${fullH}px` },
            { width: `${btnW}px`, height: `${btnH}px` },
          ],
          { duration: 150, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'forwards' },
        );
        const clipAnim = refs.clipEl.animate(
          [
            { clipPath: 'inset(0px 0px 0px 0px round 8px)' },
            { clipPath: cornerClipInset(corner, fullW, fullH, btnW, btnH) },
          ],
          { duration: 150, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'forwards' },
        );
        const fadeAnims = refs
          .fadeEls()
          .map((el) =>
            el?.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: 110,
              easing: 'ease-out',
              fill: 'forwards',
            }),
          );

        surfAnim.finished
          .catch(() => {})
          .finally(() => {
            if (token !== currentToken) return;
            closing = false;
            surfAnim.cancel();
            clipAnim.cancel();
            fadeAnims.forEach((a) => a?.cancel());
            setShowContent(false);
          });
      }
    },
  };
}
