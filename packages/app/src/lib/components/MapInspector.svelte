<script lang="ts">
  // The inspector (owner, 2026-11-25): closed until a place on the map is clicked or a map feature
  // is focused from the keyboard, then a popover tethered to that place. The tether is a marker
  // element laid out at the place's point on screen: the map's own feature elements are placed
  // with transforms (in the canvas and in its fallback overlay), which anchor positioning ignores.
  import { ringsToSvgPath } from '../inspector/inspector-model.js';
  import { isOverlayChecked } from '../studioHelpers.js';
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
  /** The map element focus came from when it moved into the inspector. */
  let cameFrom: HTMLElement | null = null;

  /** Moves keyboard focus into the inspector, remembering `from` to go back to. */
  export function enter(from: HTMLElement): void {
    cameFrom = from;
    popoverEl?.querySelector<HTMLElement>('[data-testid="inspector-body"]')?.focus({ preventScroll: true });
  }

  const focusInside = (): boolean => Boolean(popoverEl?.contains(document.activeElement));

  /** Closes the inspector; focus that was inside it goes back to the map, to the place it came from. */
  function close(): void {
    const wasInside = focusInside();
    store.closeInspector();
    if (wasInside) restoreFocus(cameFrom);
    cameFrom = null;
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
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

  /** Active area boundary (`Forest`, `Sacred Grove`, or `Lake`) projected into screen SVG path. */
  const inspectedNaturalArea = $derived.by(() => {
    void cameraKey;
    const place = store.inspected;
    const r = store.getRenderer();
    if (!place || place.territory || !r) return null;

    let outlines: number[][] | undefined;
    let kind: 'lake' | 'forest' = 'lake';
    let sacred = false;

    if (place.forcedNaturalLandmarkId) {
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === place.forcedNaturalLandmarkId);
      if (nl?.outlines && nl.outlines.length > 0 && (nl.kind === 'lake' || nl.kind === 'forest')) {
        outlines = nl.outlines;
        kind = nl.kind;
        sacred = nl.sacredReligionId != null;
      }
    } else if (place.hit?.biome === 'lake' && place.hit.waterbodyId != null) {
      const wid = place.hit.waterbodyId;
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.kind === 'lake' && n.waterbodyId === wid);
      if (nl?.outlines && nl.outlines.length > 0) {
        outlines = nl.outlines;
        kind = 'lake';
        sacred = nl.sacredReligionId != null;
      } else {
        outlines = store.summary?.lakeOutlines?.[wid];
        kind = 'lake';
      }
    }

    if (!outlines || outlines.length === 0) return null;
    const path = ringsToSvgPath(outlines, (lon, lat) => r.camera.lonLatToScreen(lon, lat));
    if (!path) return null;
    return { path, kind, sacred };
  });

  /** Active on-map marker badge for inspected natural landmarks (peaks, forests, lakes) or volcanoes. */
  const inspectedPointMarker = $derived.by(() => {
    void cameraKey;
    const place = store.inspected;
    const r = store.getRenderer();
    if (!place || place.territory || !r) return null;

    if (place.forcedNaturalLandmarkId) {
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === place.forcedNaturalLandmarkId);
      if (nl) {
        const [x, y] = r.camera.lonLatToScreen(nl.lon, nl.lat);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          return { kind: nl.kind, sacred: nl.sacredReligionId != null, x, y };
        }
      }
    }

    if (place.forcedVolcanoId != null || (place.hit?.volcano && isOverlayChecked(store.activeStyle, 'volcanoes'))) {
      const v =
        place.forcedVolcanoId != null
          ? (store.summary?.volcanoes.find((volc) => volc.id === place.forcedVolcanoId) ?? place.hit?.volcano)
          : place.hit?.volcano;
      if (v) {
        const [x, y] = r.camera.lonLatToScreen(v.lon, v.lat);
        if (Number.isFinite(x) && Number.isFinite(y)) {
          return { kind: 'volcano' as const, sacred: false, x, y };
        }
      }
    }

    if (place.hit?.biome === 'lake' && place.hit.waterbodyId != null) {
      const wid = place.hit.waterbodyId;
      const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.kind === 'lake' && n.waterbodyId === wid);
      const targetLon = nl ? nl.lon : place.lon;
      const targetLat = nl ? nl.lat : place.lat;
      const [x, y] = r.camera.lonLatToScreen(targetLon, targetLat);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        return { kind: 'lake' as const, sacred: nl?.sacredReligionId != null, x, y };
      }
    }

    return null;
  });

  $effect(() => {
    const el = popoverEl;
    if (!el) return;
    const open = el.matches(':popover-open');
    if (anchorAt && !open) el.showPopover();
    else if (!anchorAt && open) el.hidePopover();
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

{#if inspectedPointMarker}
  {@const m = inspectedPointMarker}
  <span
    class="inspect-marker"
    class:is-sacred={m.sacred}
    class:is-lake={m.kind === 'lake'}
    class:is-peak={m.kind === 'peak'}
    class:is-forest={m.kind === 'forest'}
    class:is-volcano={m.kind === 'volcano'}
    data-testid="inspect-marker"
    data-marker-kind={m.kind}
    data-sacred={m.sacred ? 'true' : undefined}
    aria-hidden="true"
    style:left="{m.x.toFixed(1)}px"
    style:top="{m.y.toFixed(1)}px"
  >
    {#if m.sacred}
      <span class="material-symbols-outlined marker-icon marker-flare" aria-hidden="true">flare</span>
    {/if}
    {#if m.kind === 'lake'}
      <span class="material-symbols-outlined marker-icon" aria-hidden="true">waves</span>
    {:else if m.kind === 'peak'}
      <span class="material-symbols-outlined marker-icon" aria-hidden="true">landscape</span>
    {:else if m.kind === 'forest'}
      <span class="material-symbols-outlined marker-icon" aria-hidden="true">forest</span>
    {:else}
      <span class="material-symbols-outlined marker-icon" aria-hidden="true">volcano</span>
    {/if}
  </span>
{/if}

<FeatureInspector
  {store}
  hit={store.inspected?.hit ?? null}
  feature={store.inspected?.feature ?? null}
  territory={store.inspected?.territory ?? null}
  forcedVolcanoId={store.inspected?.forcedVolcanoId ?? null}
  forcedNaturalLandmarkId={store.inspected?.forcedNaturalLandmarkId ?? null}
  clearBadge={store.focusedFeature !== null || inspectedPointMarker !== null}
  onclose={close} onkeydown={onKeyDown} bind:el={popoverEl} />

<style>
  .ward-outline,
  .area-outline {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
  }

  .ward-outline path,
  .area-outline path {
    fill: none;
    stroke-linejoin: round;
  }

  .ward-outline-casing,
  .area-outline-casing {
    stroke: rgba(18, 22, 29, 0.85);
    stroke-width: 5;
  }

  .ward-outline-line {
    stroke: var(--accent-brass-strong);
    stroke-width: 3;
    fill: rgba(212, 180, 117, 0.1);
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

  .inspect-marker {
    position: absolute;
    transform: translate(-50%, -50%);
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    min-width: 1.75rem;
    min-height: 1.75rem;
    padding: 0.25rem;
    border-radius: 1rem;
    border: 2px solid var(--accent-brass-strong);
    background: rgba(18, 22, 29, 0.92);
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1;
    box-shadow: 0 2px 5px rgba(0, 0, 0, 0.5);
  }

  .inspect-marker.is-forest {
    color: #9be0a0;
    border-color: #8fd694;
  }

  .inspect-marker.is-lake {
    color: #91d2fa;
    border-color: #82c8f5;
  }

  .inspect-marker.is-peak {
    color: #e6dfd0;
    border-color: #e6dfd0;
  }

  .inspect-marker.is-volcano {
    color: var(--accent-brass-strong);
    border-color: var(--accent-brass-strong);
  }

  .inspect-marker.is-sacred {
    border-color: var(--accent-brass-strong);
  }

  .marker-icon {
    font-size: 1rem;
    line-height: 1;
  }

  .marker-flare {
    color: var(--accent-brass-strong);
  }
</style>
