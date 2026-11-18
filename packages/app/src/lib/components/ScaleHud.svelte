<script lang="ts">
  import { computeScaleBar } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let scale = $derived(
    computeScaleBar(
      store.zoom,
      120,
      store.summary?.meta.planetRadiusMeters,
      store.distanceUnit,
    ),
  );
</script>

<div data-testid="scale-hud" class="studio-panel scale-hud tabular">
  <div class="scale-group">
    <span data-testid="scale-bar-label" class="scale-label">{scale.label}</span>
    <div
      data-testid="scale-bar-rule"
      class="scale-rule"
      style:width="{scale.widthPx}px"
      aria-hidden="true"
    >
      <span class="tick tick-left"></span>
      <span class="tick tick-mid"></span>
      <span class="tick tick-right"></span>
    </div>
  </div>

  <span class="divider" aria-hidden="true"></span>

  <span data-testid="cursor-coords" class="coord-readout">
    {store.cursorLat.toFixed(2)}°, {store.cursorLon.toFixed(2)}°
  </span>
</div>

<style>
  .scale-hud {
    align-self: flex-start;
    pointer-events: auto;
    padding: 7px 12px;
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.2;
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--text-primary);
    user-select: none;
  }

  .scale-group {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .scale-label {
    color: var(--accent-brass);
    font-weight: 600;
    min-width: 50px;
    text-align: right;
  }

  .scale-rule {
    position: relative;
    height: 8px;
    border-bottom: 2px solid var(--text-primary);
    box-sizing: border-box;
  }

  .tick {
    position: absolute;
    bottom: 0;
    width: 1.5px;
    background: var(--text-primary);
  }

  .tick-left {
    left: 0;
    height: 8px;
  }

  .tick-mid {
    left: 50%;
    transform: translateX(-50%);
    height: 5px;
    background: var(--text-secondary);
  }

  .tick-right {
    right: 0;
    height: 8px;
  }

  .divider {
    width: 1px;
    height: 14px;
    background: var(--border-subtle);
  }

  .coord-readout {
    color: var(--text-secondary);
    min-width: 124px;
  }
</style>
