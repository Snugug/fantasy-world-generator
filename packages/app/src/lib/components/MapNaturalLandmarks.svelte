<script lang="ts">
  import { ringsToSvgPath } from '../inspector/inspector-model.js';
  import type { NaturalLandmarkSummary } from '../../worker/protocol.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let {
    store,
    cameraKey,
    hoveredId = null,
  }: {
    store: WorldStudioStore;
    cameraKey: string;
    hoveredId?: string | null;
  } = $props();

  const activeNaturalId = $derived.by((): string | null => {
    const ins = store.inspected;
    if (!ins || ins.territory) return null;
    if (ins.forcedNaturalLandmarkId) return ins.forcedNaturalLandmarkId;
    const hit = ins.hit;
    if (hit?.biome === 'lake' && hit.waterbodyId != null) {
      return (
        (store.summary?.naturalLandmarks ?? []).find(
          (n) => n.kind === 'lake' && n.waterbodyId === hit.waterbodyId,
        )?.id ?? null
      );
    }
    return null;
  });

  const visiblePins = $derived.by(() => {
    void cameraKey;
    if (store.zoom >= 13.5) return [];
    const r = store.getRenderer();
    const list = store.summary?.naturalLandmarks;
    if (!r || !list || list.length === 0) return [];
    const w = store.viewportWidth;
    const h = store.viewportHeight;
    const out: Array<{
      nl: NaturalLandmarkSummary;
      sx: number;
      sy: number;
      sacred: boolean;
    }> = [];
    for (const nl of list) {
      if (nl.id === activeNaturalId) continue;
      const [sx, sy] = r.camera.lonLatToScreen(nl.lon, nl.lat);
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue;
      if (sx < -32 || sx > w + 32 || sy < -32 || sy > h + 32) continue;
      out.push({ nl, sx, sy, sacred: nl.sacredReligionId != null });
    }
    return out;
  });

  const hoverPreview = $derived.by(() => {
    void cameraKey;
    if (!hoveredId || store.zoom >= 13.5) return null;
    if (hoveredId === activeNaturalId) return null;
    const r = store.getRenderer();
    const nl = (store.summary?.naturalLandmarks ?? []).find((n) => n.id === hoveredId);
    if (!r || !nl?.outlines || nl.outlines.length === 0) return null;
    const path = ringsToSvgPath(nl.outlines, (lon, lat) => r.camera.lonLatToScreen(lon, lat));
    if (!path) return null;
    return { path, kind: nl.kind, sacred: nl.sacredReligionId != null };
  });
</script>

{#if hoverPreview}
  <svg
    class="nl-hover-area"
    data-testid="natural-area-preview"
    aria-hidden="true"
    focusable="false"
  >
    <path
      class="nl-hover-path"
      class:is-sacred={hoverPreview.sacred}
      class:is-forest={hoverPreview.kind === 'forest' && !hoverPreview.sacred}
      class:is-lake={hoverPreview.kind === 'lake' && !hoverPreview.sacred}
      d={hoverPreview.path}
      fill-rule="evenodd"
    />
  </svg>
{/if}

{#if visiblePins.length > 0}
  <div class="nl-layer" data-testid="natural-landmarks-layer" aria-hidden="true">
    {#each visiblePins as pin (pin.nl.id)}
      {@const isLake = pin.nl.kind === 'lake'}
      {@const isPeak = pin.nl.kind === 'peak'}
      <span
        class="nl-pin"
        class:is-hovered={pin.nl.id === hoveredId}
        class:is-sacred={pin.sacred}
        class:is-lake={isLake}
        class:is-peak={isPeak}
        class:is-forest={!isLake && !isPeak}
        data-testid="natural-landmark-pin"
        data-landmark-id={pin.nl.id}
        data-landmark-kind={pin.nl.kind}
        data-landmark-name={pin.nl.name}
        data-sacred={pin.sacred ? 'true' : undefined}
        style:left="{pin.sx.toFixed(1)}px"
        style:top="{pin.sy.toFixed(1)}px"
      >
        {#if pin.sacred}
          <span class="material-symbols-outlined nl-icon nl-flare" aria-hidden="true">flare</span>
        {/if}
        {#if isLake}
          <span class="material-symbols-outlined nl-icon" aria-hidden="true">waves</span>
        {:else if isPeak}
          <span class="material-symbols-outlined nl-icon" aria-hidden="true">landscape</span>
        {:else}
          <span class="material-symbols-outlined nl-icon" aria-hidden="true">forest</span>
        {/if}
      </span>
    {/each}
  </div>
{/if}

<style>
  .nl-hover-area {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    pointer-events: none;
  }

  .nl-hover-path {
    stroke-width: 2;
    stroke-dasharray: 4 3;
    stroke-linejoin: round;
  }

  .nl-hover-path.is-sacred {
    stroke: var(--accent-brass);
    fill: rgba(212, 180, 117, 0.14);
  }

  .nl-hover-path.is-forest {
    stroke: #8fd694;
    fill: rgba(110, 185, 118, 0.14);
  }

  .nl-hover-path.is-lake {
    stroke: #82c8f5;
    fill: rgba(105, 180, 240, 0.14);
  }

  .nl-layer {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }

  .nl-pin {
    position: absolute;
    transform: translate(-50%, -50%);
    pointer-events: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    min-width: 1.5rem;
    min-height: 1.5rem;
    padding: 0.25rem;
    border-radius: 1rem;
    border: 1px solid rgba(255, 255, 255, 0.28);
    background: rgba(18, 22, 29, 0.78);
    color: var(--text-primary);
    font-size: 0.75rem;
    line-height: 1;
    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.45);
    transition: border-color 0.15s ease, background-color 0.15s ease;
  }

  .nl-pin.is-forest {
    color: #9be0a0;
    border-color: rgba(143, 214, 148, 0.45);
  }

  .nl-pin.is-lake {
    color: #91d2fa;
    border-color: rgba(130, 200, 245, 0.45);
  }

  .nl-pin.is-peak {
    color: #e6dfd0;
    border-color: rgba(230, 223, 208, 0.45);
  }

  .nl-pin.is-sacred {
    border-color: var(--accent-brass);
  }

  .nl-pin.is-hovered {
    background: rgba(21, 26, 34, 0.96);
    border-color: var(--accent-brass-strong);
  }

  .nl-icon {
    font-size: 1rem;
    line-height: 1;
  }

  .nl-flare {
    color: var(--accent-brass-strong);
  }
</style>
