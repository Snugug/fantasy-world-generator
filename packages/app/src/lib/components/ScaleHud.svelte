<script lang="ts">
  import { computeScaleBar } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const SCALE_RULE_MAX_PX = 80;

  let scale = $derived(
    computeScaleBar(
      store.zoom,
      SCALE_RULE_MAX_PX,
      store.summary?.meta.planetRadiusMeters,
      store.distanceUnit,
    ),
  );
</script>

<div data-testid="scale-hud" class="studio-panel scale-hud tabular">
  <div class="scale-group">
    <span data-testid="scale-bar-label" class="scale-label">{scale.label}</span>
    <div class="scale-rule-slot" aria-hidden="true">
      <div
        data-testid="scale-bar-rule"
        class="scale-rule"
        style:width="{((scale.widthPx / SCALE_RULE_MAX_PX) * 100).toFixed(2)}%"
      >
        <span class="tick tick-left"></span>
        <span class="tick tick-mid"></span>
        <span class="tick tick-right"></span>
      </div>
    </div>
  </div>

  <span class="divider" aria-hidden="true"></span>

  <span data-testid="zoom-readout" class="zoom-readout" title="Zoom level">
    z{store.zoom.toFixed(1)}
  </span>

  <span class="divider" aria-hidden="true"></span>

  <span data-testid="cursor-coords" class="coord-readout">
    {store.cursorLat.toFixed(2)}°, {store.cursorLon.toFixed(2)}°
  </span>

</div>

<style>
  .scale-hud {
    width: 100%;
    pointer-events: auto;
    padding: 0.5rem 0.75rem;
    font-family: var(--font-mono);
    font-size: 0.75rem;
    line-height: 1.2;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    color: var(--text-primary);
    user-select: none;
  }

  .scale-group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .scale-label {
    color: var(--accent-brass);
    font-weight: 500;
    min-width: 3rem;
    text-align: right;
    white-space: nowrap;
  }

  .scale-rule-slot {
    width: 5rem;
    display: flex;
    align-items: flex-end;
  }

  .scale-rule {
    position: relative;
    height: 0.5rem;
    border-bottom: 2px solid var(--text-primary);
    box-sizing: border-box;
  }

  .tick {
    position: absolute;
    bottom: 0;
    width: 0;
    border-left: 1.5px solid var(--text-primary);
  }

  .tick-left {
    left: 0;
    height: 100%;
  }

  .tick-mid {
    left: 50%;
    transform: translateX(-50%);
    height: 50%;
    border-left-color: var(--text-secondary);
  }

  .tick-right {
    right: 0;
    height: 100%;
  }

  .divider {
    width: 0;
    height: 1rem;
    border-left: 1px solid var(--border-subtle);
  }

  .zoom-readout {
    color: var(--text-primary);
    font-weight: 500;
    min-width: 2.75rem;
    text-align: center;
    white-space: nowrap;
  }

  .coord-readout {
    color: var(--text-secondary);
    min-width: 6.75rem;
    white-space: nowrap;
  }
</style>
