<script lang="ts">
  // The inspector (owner, 2026-11-25): closed until a place on the map is clicked or a map feature
  // is focused from the keyboard, then a popover tethered to that place. The tether is a marker
  // element laid out at the place's point on screen: the map's own feature elements are placed
  // with transforms (in the canvas and in its fallback overlay), which anchor positioning ignores.
  import type { Point } from '../inspector-drag.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import FeatureInspector from './FeatureInspector.svelte';

  let {
    store,
    cameraKey,
    restoreFocus,
  }: {
    store: WorldStudioStore;
    cameraKey: string;
    /** Puts keyboard focus back on the map where it was before it moved into the inspector. */
    restoreFocus: (from: HTMLElement | null) => void;
  } = $props();

  let popoverEl: HTMLElement | undefined = $state();
  /** User-placed viewport coordinates while the inspector stays open; resets when closed. */
  let customPos: Point | null = $state(null);
  /** Last resolved inspection while open, preventing popover hide/show flash during in-flight lookups when docked. */
  let lastInspected = $state.raw<typeof store.inspected>(null);
  let moveAnnouncement = $state('');
  let announceTimer: ReturnType<typeof setTimeout> | null = null;
  let announceFrame: number | null = null;
  /** The map element focus came from when it moved into the inspector. */
  let cameFrom: HTMLElement | null = null;

  function clearMoveTimers(): void {
    if (announceTimer !== null) {
      clearTimeout(announceTimer);
      announceTimer = null;
    }
    if (announceFrame !== null) {
      cancelAnimationFrame(announceFrame);
      announceFrame = null;
    }
  }

  function announceMove(message: string): void {
    clearMoveTimers();
    const setAndSchedule = () => {
      moveAnnouncement = message;
      announceTimer = setTimeout(() => {
        moveAnnouncement = '';
        announceTimer = null;
      }, 1000);
    };
    if (moveAnnouncement === message) {
      moveAnnouncement = '';
      announceFrame = requestAnimationFrame(() => {
        announceFrame = null;
        setAndSchedule();
      });
    } else {
      setAndSchedule();
    }
  }

  $effect(() => () => clearMoveTimers());

  $effect(() => {
    if (store.inspected) {
      lastInspected = store.inspected;
    } else if (!store.inspectorShown) {
      lastInspected = null;
      customPos = null;
    }
  });

  const shownInspected = $derived(
    store.inspected ?? (customPos && store.inspectorShown ? lastInspected : null),
  );

  /** Moves keyboard focus into the inspector, remembering `from` to go back to. */
  export function enter(from: HTMLElement): void {
    cameFrom = from;
    popoverEl?.querySelector<HTMLElement>('[data-testid="inspector-body"]')?.focus({ preventScroll: true });
  }

  const focusInside = (): boolean => Boolean(popoverEl?.contains(document.activeElement));

  /** Closes the inspector; focus that was inside it goes back to the map, to the place it came from. */
  function close(): void {
    const wasInside = focusInside();
    customPos = null;
    lastInspected = null;
    store.closeInspector();
    if (wasInside) restoreFocus(cameFrom);
    cameFrom = null;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    // Back out of the inspector to the map feature it was entered from (Tab forwards leaves the map).
    const onBody = (e.target as HTMLElement | null)?.dataset.testid === 'inspector-body';
    if (e.key === 'Tab' && e.shiftKey && onBody && cameFrom) {
      e.preventDefault();
      e.stopPropagation();
      const from = cameFrom;
      cameFrom = null;
      restoreFocus(from);
    }
  }

  const anchorAt = $derived.by((): [number, number] | null => {
    const place = store.inspected;
    void cameraKey;
    const r = store.getRenderer();
    if (!place || !r) return null;
    const [x, y] = r.camera.lonLatToScreen(place.lon, place.lat);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  });

  /** The ward inspected, if the thing inspected is a ward (via its label, button, or keyboard). */
  const wardInspected = $derived.by((): { settlementId: number; wardId: string } | null => {
    const place = store.inspected;
    if (!place?.feature || place.feature.kind !== 'ward') return null;
    return { settlementId: place.feature.settlementId, wardId: place.feature.wardId };
  });

  // The ward's boundary comes with the town's street-level details: asked for when first wanted.
  $effect(() => {
    if (wardInspected) store.ensureCityA11y(wardInspected.settlementId);
  });

  /** The inspected ward's boundary on screen, as an SVG path (owner, 2026-11-25: "an outline of the ward"). */
  const wardPath = $derived.by((): string | null => {
    const ref = wardInspected;
    void cameraKey;
    const r = store.getRenderer();
    if (!ref || !r) return null;
    const outline = store.getCityA11y(ref.settlementId)?.wards.find((w) => w.id === ref.wardId)?.outline;
    if (!outline || outline.length < 6) return null;
    let d = '';
    for (let i = 0; i + 1 < outline.length; i += 2) {
      const [x, y] = r.camera.lonLatToScreen(outline[i]!, outline[i + 1]!);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return `${d}Z`;
  });

  const shouldShowPopover = $derived(Boolean(anchorAt || (customPos && shownInspected)));

  $effect(() => {
    const el = popoverEl;
    if (!el) return;
    const open = el.matches(':popover-open');
    if (shouldShowPopover && !open) el.showPopover();
    else if (!shouldShowPopover && open) el.hidePopover();
  });
</script>

<svelte:window
  onkeydown={(e) => {
    // Escape anywhere else on the page (the map handles its own, MapViewport.svelte).
    if (e.key === 'Escape' && !e.defaultPrevented && store.inspectorShown) close();
  }}
/>

{#if wardPath}
  <svg class="ward-outline" data-testid="ward-outline" aria-hidden="true" focusable="false">
    <path class="ward-outline-casing" d={wardPath} />
    <path class="ward-outline-line" d={wardPath} />
  </svg>
{/if}

{#if anchorAt}
  <span
    class="inspect-anchor"
    data-testid="inspect-anchor"
    aria-hidden="true"
    style:left="{anchorAt[0].toFixed(1)}px"
    style:top="{anchorAt[1].toFixed(1)}px"
  ></span>
{/if}

<FeatureInspector
  {store}
  hit={shownInspected?.hit ?? null}
  feature={shownInspected?.feature ?? null}
  clearBadge={store.focusedFeature !== null}
  {customPos}
  onPositionChange={(pos) => {
    if (store.inspected) lastInspected = store.inspected;
    customPos = pos;
  }}
  onResetPosition={() => (customPos = null)}
  onAnnounceMove={announceMove}
  onclose={close} onkeydown={onKeyDown} bind:el={popoverEl} />

<div
  class="visually-hidden"
  role="status"
  aria-live="polite"
  aria-atomic="true"
  data-testid="inspector-move-live"
>
  {moveAnnouncement}
</div>

<style>
  .ward-outline {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
  }

  .ward-outline path {
    fill: none;
    stroke-linejoin: round;
  }

  .ward-outline-casing {
    stroke: rgba(18, 22, 29, 0.85);
    stroke-width: 5;
  }

  .ward-outline-line {
    stroke: var(--accent-brass-strong);
    stroke-width: 3;
    fill: rgba(212, 180, 117, 0.1);
  }

  .inspect-anchor {
    position: absolute;
    width: 0;
    height: 0;
    pointer-events: none;
    anchor-name: --map-inspected;
  }
</style>
