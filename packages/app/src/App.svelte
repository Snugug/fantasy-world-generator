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

    <div class="right-rail">
      <div data-testid="top-right-dock" class="top-right-dock">
        <BiomeInfoPopover {store} />
      </div>

      <div data-testid="bottom-right-dock" class="bottom-right-dock">
        <StyleAndLayersPanel {store} />
      </div>
    </div>
  </div>

  <LoadingOverlay {store} />
</main>

<style>
  .studio-shell {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  /* Wrapper only so the studio can be made inert; it adds no box. */
  .studio-content {
    display: contents;
  }

  .left-rail {
    position: absolute;
    top: 0.75rem;
    right: 0.75rem;
    bottom: 0.75rem;
    left: 0.75rem;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-start;
    gap: 0.75rem;
    z-index: 20;
    pointer-events: none;
  }

  .left-dock {
    min-height: 0;
    max-width: 100%;
    flex: 0 1 auto;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 0.25rem;
    margin: -0.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    pointer-events: auto;
  }

  .bottom-left-hud {
    width: 22.5rem;
    max-width: 100%;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    pointer-events: none;
  }

  .right-rail {
    position: absolute;
    top: 0.75rem;
    right: 0.75rem;
    bottom: 0.75rem;
    left: 0.75rem;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    align-items: flex-end;
    gap: 0.75rem;
    z-index: 25;
    pointer-events: none;
  }

  .top-right-dock,
  .bottom-right-dock {
    min-height: 0;
    max-width: 100%;
    flex: 0 1 auto;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    pointer-events: none;
  }

  .bottom-right-dock {
    justify-content: flex-end;
  }
</style>
