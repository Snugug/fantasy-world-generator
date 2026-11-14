<script lang="ts">
  import { degToRad, EARTH_RADIUS_METERS } from '@fantasy-maps/core';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  let scaleLabel = $derived.by(() => {
    const metersPerPx =
      (Math.cos(degToRad(store.cursorLat)) * 2 * Math.PI * EARTH_RADIUS_METERS) /
      (512 * 2 ** store.zoom);
    const barMeters = metersPerPx * 100;
    return barMeters >= 1000 ? `${(barMeters / 1000).toFixed(1)} km` : `${Math.round(barMeters)} m`;
  });
</script>

<div style="position: absolute; bottom: 12px; left: 12px; background: rgba(20, 23, 28, 0.88); border: 1px solid #2e3440; border-radius: 6px; padding: 6px 10px; font-size: 12px; display: flex; gap: 14px; align-items: center;">
  <span>z{store.zoom.toFixed(1)}</span>
  <span>{store.cursorLat.toFixed(2)}°, {store.cursorLon.toFixed(2)}°</span>
  <span style="border-bottom: 2px solid #eceff4; width: 100px; text-align: center;">{scaleLabel}</span>
</div>
