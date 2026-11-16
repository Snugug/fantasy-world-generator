<script lang="ts">
  import BiomeInfoPopover from './lib/components/BiomeInfoPopover.svelte';
  import FeatureInspector from './lib/components/FeatureInspector.svelte';
  import GeneratorPanel from './lib/components/GeneratorPanel.svelte';
  import LoadingOverlay from './lib/components/LoadingOverlay.svelte';
  import MapViewport from './lib/components/MapViewport.svelte';
  import ScaleHud from './lib/components/ScaleHud.svelte';
  import StyleAndLayersPanel from './lib/components/StyleAndLayersPanel.svelte';
  import { WorldStudioStore } from './lib/worldStore.svelte.js';

  const store = new WorldStudioStore();

  // The full (generate) loading overlay is modal: the studio behind it is inert. The
  // compact overlay of an in-place edit is not.
  const studioInert = $derived(store.progress?.mode === 'generate');
</script>

<main class="studio-shell">
  <div class="studio-content" data-testid="studio-content" inert={studioInert}>
    <MapViewport {store} />

    <div class="left-rail">
      <div data-testid="left-dock" class="left-dock studio-scroller">
        <GeneratorPanel {store} />
      </div>

      <div data-testid="bottom-left-hud" class="bottom-left-hud">
        <FeatureInspector {store} />
        <ScaleHud {store} />
      </div>
    </div>

    <div data-testid="top-right-dock" class="top-right-dock">
      <BiomeInfoPopover {store} />
    </div>

    <div data-testid="bottom-right-dock" class="bottom-right-dock">
      <StyleAndLayersPanel {store} />
    </div>
  </div>

  <LoadingOverlay {store} />
</main>

<style>
  .studio-shell {
    position: relative;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
  }

  /* Wrapper only so the studio can be made inert; it adds no box. */
  .studio-content {
    display: contents;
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

  .top-right-dock {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 25;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    pointer-events: none;
  }

  .bottom-right-dock {
    position: absolute;
    right: 12px;
    bottom: 12px;
    z-index: 25;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    pointer-events: none;
  }
</style>
