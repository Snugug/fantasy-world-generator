<script lang="ts">
  import { computeScaleBar } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let scale = $derived(
    computeScaleBar(store.centerLat, store.zoom, store.summary?.meta.planetRadiusMeters),
  );
</script>

<div class="studio-panel scale-hud tabular">
  <div class="scale-group">
    <span data-testid="scale-bar-label" class="scale-label">{scale.label}</span>
    <div
      data-testid="scale-bar-rule"
      class="scale-rule"
      style:width="{scale.barWidthPx}px"
      aria-hidden="true"
    >
      <span class="tick tick-left"></span>
      <span class="tick tick-mid"></span>
      <span class="tick tick-right"></span>
    </div>
  </div>

  <span class="divider" aria-hidden="true"></span>

  <span class="zoom-readout">z{store.zoom.toFixed(1)}</span>

  <span class="divider" aria-hidden="true"></span>

  <span class="coord-readout">
    {store.cursorLat.toFixed(2)}°, {store.cursorLon.toFixed(2)}°
  </span>
</div>

<style>
  .scale-hud {
    position: absolute;
    bottom: 12px;
    left: 12px;
    padding: 7px 12px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    line-height: 1.2;
    display: flex;
    align-items: center;
    gap: 11px;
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
    min-width: 54px;
    text-align: right;
  }

  .scale-rule {
    position: relative;
    height: 7px;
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
    height: 7px;
  }

  .tick-mid {
    left: 50%;
    transform: translateX(-50%);
    height: 4px;
    background: var(--text-secondary);
  }

  .tick-right {
    right: 0;
    height: 7px;
  }

  .divider {
    width: 1px;
    height: 13px;
    background: var(--border-subtle);
  }

  .zoom-readout {
    color: var(--text-secondary);
    min-width: 34px;
  }

  .coord-readout {
    color: var(--text-secondary);
    min-width: 118px;
  }
</style>
