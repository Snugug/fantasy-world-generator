<script lang="ts">
  import FeatureInspector from './lib/components/FeatureInspector.svelte';
  import GeneratorPanel from './lib/components/GeneratorPanel.svelte';
  import MapViewport from './lib/components/MapViewport.svelte';
  import ScaleHud from './lib/components/ScaleHud.svelte';
  import StyleAndLayersPanel from './lib/components/StyleAndLayersPanel.svelte';
  import { WorldStudioStore } from './lib/worldStore.svelte.js';

  const store = new WorldStudioStore();
</script>

<main class="studio-shell">
  <MapViewport {store} />

  <div class="left-rail">
    <div data-testid="left-dock" class="left-dock studio-scroller">
      <GeneratorPanel {store} />
      <StyleAndLayersPanel {store} />
    </div>

    <div data-testid="bottom-left-hud" class="bottom-left-hud">
      <FeatureInspector {store} />
      <ScaleHud {store} />
    </div>
  </div>
</main>

<style>
  .studio-shell {
    position: relative;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
  }

  .left-rail {
    position: absolute;
    top: 12px;
    bottom: 12px;
    left: 12px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    z-index: 20;
    pointer-events: none;
  }

  .left-dock {
    min-height: 0;
    flex: 0 1 auto;
    overflow-y: auto;
    overflow-x: hidden;
    display: flex;
    flex-direction: column;
    gap: 8px;
    pointer-events: auto;
  }

  .bottom-left-hud {
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    pointer-events: none;
  }
</style>
