<script lang="ts">
  import FeatureInspector from './lib/components/FeatureInspector.svelte';
  import GeneratorPanel from './lib/components/GeneratorPanel.svelte';
  import MapViewport from './lib/components/MapViewport.svelte';
  import ScaleHud from './lib/components/ScaleHud.svelte';
  import ShaderStudioPanel from './lib/components/ShaderStudioPanel.svelte';
  import StyleAndLayersPanel from './lib/components/StyleAndLayersPanel.svelte';
  import { WorldStudioStore } from './lib/worldStore.svelte.js';

  const store = new WorldStudioStore();
</script>

<main style="position: relative; width: 100vw; height: 100vh;">
  <MapViewport {store} />
  <div style="position: absolute; top: 12px; left: 12px; display: grid; gap: 10px; z-index: 10;">
    <GeneratorPanel {store} />
    <StyleAndLayersPanel {store} />
  </div>
  <ShaderStudioPanel {store} />
  <FeatureInspector {store} />
  <ScaleHud {store} />
</main>
