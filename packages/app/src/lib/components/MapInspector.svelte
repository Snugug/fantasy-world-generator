<script lang="ts">
  // The inspector (owner, 2026-11-25): closed until a place on the map is clicked or a map feature
  // is focused from the keyboard, then a popover tethered to that place. The tether is a marker
  // element laid out at the place's point on screen: the map's own feature elements are placed
  // with transforms (in the canvas and in its fallback overlay), which anchor positioning ignores.
  import { ringsToSvgPath } from '../inspector/inspector-model.js';
  import type { Point } from '../inspector-drag.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import FeatureInspector from './FeatureInspector.svelte';

  let {
    store,
    cameraKey,
    hoveredNaturalLandmarkId = null,
    hoveredWard = null,
    restoreFocus,
  }: {
    store: WorldStudioStore;
    cameraKey: string;
    hoveredNaturalLandmarkId?: string | null;
    hoveredWard?: { settlementId: number; wardId: string } | null;
    /** Puts keyboard focus back on the map where it was before it moved into the inspector. */
    restoreFocus: (from: HTMLElement | null) => void;
  } = $props();

  let popoverEl: HTMLElement | undefined = $state();
  /** User-placed viewport coordinates while the inspector stays open; resets when closed. */
  let customPos: Point | null = $state(null);
  let hoveredChipWard = $state<{ settlementId: number; wardId: string } | null>(null);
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

  /** Active quarter outline on map: label hover, inspector chip hover/focus, Tab/keyboard focus, or open inspector. */
  const activeWard = $derived.by((): { settlementId: number; wardId: string } | null => {
    if (hoveredWard) return hoveredWard;
    if (hoveredChipWard) return hoveredChipWard;
    if (store.focusedFeature?.kind === 'ward') {
      return { settlementId: store.focusedFeature.settlementId, wardId: store.focusedFeature.wardId };
    }
    return wardInspected;
  });

  // The ward's boundary comes with the town's street-level details: asked for when first wanted.
  $effect(() => {
    if (activeWard) store.ensureCityA11y(activeWard.settlementId);
  });

  const activeWardOutline = $derived.by((): number[] | null => {
    const ref = activeWard;
    if (!ref) return null;
    const outline = store.getCityA11y(ref.settlementId)?.wards.find((w) => w.id === ref.wardId)?.outline;
    return outline && outline.length >= 6 ? outline : null;
  });

  $effect(() => {
    const outline = activeWardOutline;
    const renderer = store.getRenderer();
    if (!renderer) return;
    renderer.setHighlightRing(outline);
    store.requestRender();
    return () => {
      renderer.setHighlightRing(null);
      store.requestRender();
    };
  });

  /** Active area boundary (`Forest` or `Lake`) projected into screen SVG path. */
  const inspectedNaturalArea = $derived.by(() => {
    void cameraKey;
    const place = shownInspected;
    const r = store.getRenderer();
    if (!place || place.territory || !r) return null;

    let outlines: number[][] | undefined;
    let kind: 'lake' | 'forest' = 'lake';
    let sacred = false;

    const isLandmarkSacred = (nl: { sacredReligionIds?: number[]; sacredReligionId?: number }) =>
      (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null;

    if (place.forcedNaturalLandmarkId) {
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === place.forcedNaturalLandmarkId);
      if (nl?.outlines && nl.outlines.length > 0 && (nl.kind === 'lake' || nl.kind === 'forest')) {
        outlines = nl.outlines;
        kind = nl.kind;
        sacred = isLandmarkSacred(nl);
      }
    } else if (place.hit?.biome === 'lake' && place.hit.waterbodyId != null) {
      const wid = place.hit.waterbodyId;
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.kind === 'lake' && n.waterbodyId === wid);
      if (nl?.outlines && nl.outlines.length > 0) {
        outlines = nl.outlines;
        kind = 'lake';
        sacred = isLandmarkSacred(nl);
      } else {
        outlines = store.summary?.lakeOutlines?.[wid];
        kind = 'lake';
      }
    }

    if (!outlines || outlines.length === 0) return null;
    const path = ringsToSvgPath(outlines, (lon, lat) => r.camera.lonLatToScreen(lon, lat));
    if (!path) return null;
    return { path, kind, sacred, id: place.forcedNaturalLandmarkId ?? null };
  });

  /** Dashed hover preview of a Forest or Lake area when hovering its map icon or label. */
  const hoveredNaturalArea = $derived.by(() => {
    void cameraKey;
    if (!hoveredNaturalLandmarkId || store.zoom >= 14.0) return null;
    if (inspectedNaturalArea?.id && hoveredNaturalLandmarkId === inspectedNaturalArea.id) return null;
    const r = store.getRenderer();
    const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === hoveredNaturalLandmarkId);
    if (!r || !nl?.outlines || nl.outlines.length === 0 || (nl.kind !== 'lake' && nl.kind !== 'forest')) {
      return null;
    }
    const path = ringsToSvgPath(nl.outlines, (lon, lat) => r.camera.lonLatToScreen(lon, lat));
    if (!path) return null;
    return {
      path,
      kind: nl.kind,
      sacred: (nl.sacredReligionIds?.length ?? 0) > 0 || nl.sacredReligionId != null,
    };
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

{#if activeWard && activeWardOutline}
  <span class="visually-hidden" data-testid="ward-outline" data-ward-id={activeWard.wardId} aria-hidden="true"></span>
{/if}

{#if hoveredNaturalArea}
  <svg class="area-preview" data-testid="natural-area-preview" aria-hidden="true" focusable="false">
    <path
      class="area-preview-line"
      class:is-forest={hoveredNaturalArea.kind === 'forest'}
      class:is-lake={hoveredNaturalArea.kind === 'lake'}
      d={hoveredNaturalArea.path}
      fill-rule="evenodd"
    />
  </svg>
{/if}

{#if inspectedNaturalArea}
  <svg class="area-outline" data-testid="natural-area-outline" aria-hidden="true" focusable="false">
    <path class="area-outline-casing" d={inspectedNaturalArea.path} />
    <path
      class="area-outline-line"
      class:is-sacred={inspectedNaturalArea.sacred}
      class:is-forest={inspectedNaturalArea.kind === 'forest' && !inspectedNaturalArea.sacred}
      class:is-lake={inspectedNaturalArea.kind === 'lake' && !inspectedNaturalArea.sacred}
      d={inspectedNaturalArea.path}
      fill-rule="evenodd"
    />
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
  territory={shownInspected?.territory ?? null}
  forcedVolcanoId={shownInspected?.forcedVolcanoId ?? null}
  forcedNaturalLandmarkId={shownInspected?.forcedNaturalLandmarkId ?? null}
  clearBadge={store.focusedFeature !== null}
  {customPos}
  onPositionChange={(pos) => {
    if (store.inspected) lastInspected = store.inspected;
    customPos = pos;
  }}
  onResetPosition={() => (customPos = null)}
  onAnnounceMove={announceMove}
  onHoverWard={(w) => (hoveredChipWard = w)}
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
  .area-outline,
  .area-preview {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
  }

  .area-outline path {
    fill: none;
    stroke-linejoin: round;
  }

  .area-preview-line {
    stroke-width: 2;
    stroke-dasharray: 4 3;
    stroke-linejoin: round;
  }

  .area-preview-line.is-forest {
    stroke: #8fd694;
    fill: rgba(110, 185, 118, 0.14);
  }

  .area-preview-line.is-lake {
    stroke: #82c8f5;
    fill: rgba(105, 180, 240, 0.14);
  }

  .area-outline-casing {
    stroke: rgba(18, 22, 29, 0.85);
    stroke-width: 5;
  }

  .area-outline-line.is-sacred {
    stroke: var(--accent-brass-strong);
    stroke-width: 3;
    fill: rgba(212, 180, 117, 0.16);
  }

  .area-outline-line.is-forest {
    stroke: #8fd694;
    stroke-width: 3;
    fill: rgba(110, 185, 118, 0.16);
  }

  .area-outline-line.is-lake {
    stroke: #82c8f5;
    stroke-width: 3;
    fill: rgba(105, 180, 240, 0.16);
  }

  .inspect-anchor {
    position: absolute;
    width: 0;
    height: 0;
    pointer-events: none;
    anchor-name: --map-inspected;
  }
</style>
