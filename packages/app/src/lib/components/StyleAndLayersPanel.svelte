<script lang="ts">
  import { BUILT_IN_STYLES } from '@fantasy-maps/renderer';
  import { CARTOGRAPHIC_OVERLAYS, isOverlayChecked } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();
</script>

<section class="studio-panel style-panel" aria-labelledby="style-panel-heading">
  <h2 id="style-panel-heading" class="panel-title">Style &amp; Overlays</h2>

  <div class="style-select-row">
    <label for="map-style-select" class="field-label">Map Style</label>
    <select
      id="map-style-select"
      name="mapStyle"
      data-testid="style-select"
      class="field-select"
      value={store.activeStyle.id}
      onchange={(e) => store.selectBuiltInStyle((e.currentTarget as HTMLSelectElement).value)}
    >
      {#each BUILT_IN_STYLES as s (s.id)}
        <option value={s.id}>{s.name}</option>
      {/each}
    </select>
  </div>

  <div class="overlays-section" role="group" aria-label="Cartographic Overlays">
    <div class="sub-heading">Cartographic Overlays</div>
    <div class="overlay-list">
      {#each CARTOGRAPHIC_OVERLAYS as overlay (overlay.id)}
        <label for={overlay.inputId} class="overlay-item">
          <input
            id={overlay.inputId}
            name={overlay.inputName}
            data-testid={overlay.testId}
            type="checkbox"
            checked={isOverlayChecked(store.activeStyle, overlay.id)}
            onchange={(e) =>
              store.toggleOverlay(overlay.id, (e.currentTarget as HTMLInputElement).checked)}
          />
          <span>{overlay.label}</span>
        </label>
      {/each}
    </div>
  </div>

  <button
    type="button"
    data-testid="toggle-shader-editor"
    class="shader-studio-btn"
    class:active={store.showShaderStudio}
    aria-expanded={store.showShaderStudio}
    onclick={() => (store.showShaderStudio = !store.showShaderStudio)}
  >
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5.2 4.2 1.8 8l3.4 3.8M10.8 4.2 14.2 8l-3.4 3.8M9.1 2.6 6.9 13.4"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span>{store.showShaderStudio ? 'Close GLSL Shader Studio' : 'GLSL Shader Studio'}</span>
  </button>
</section>

<style>
  .style-panel {
    width: 300px;
    padding: 13px 14px;
    display: grid;
    gap: 10px;
  }

  .panel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }

  .style-select-row {
    display: grid;
    gap: 4px;
  }

  .field-label {
    font-size: 12px;
    font-weight: 500;
    color: var(--text-secondary);
  }

  .field-select {
    width: 100%;
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 5px 8px;
    font-size: 12.5px;
    cursor: pointer;
  }

  .overlays-section {
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
    display: grid;
    gap: 5px;
  }

  .sub-heading {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .overlay-list {
    display: grid;
    gap: 3px;
  }

  .overlay-item {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12.5px;
    padding: 2.5px 4px;
    border-radius: 4px;
    cursor: pointer;
    color: var(--text-primary);
    transition: background-color 120ms ease;
  }

  .overlay-item:hover {
    background: rgba(255, 255, 255, 0.04);
  }

  .overlay-item input[type='checkbox'] {
    margin: 0;
    width: 14px;
    height: 14px;
    cursor: pointer;
  }

  .shader-studio-btn {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    background: var(--panel-elevated);
    color: var(--accent-brass);
    border: 1px solid rgba(212, 180, 117, 0.42);
    border-radius: 6px;
    padding: 6.5px 10px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease;
  }

  .shader-studio-btn:hover {
    background: #242d3b;
    border-color: var(--accent-brass);
  }

  .shader-studio-btn.active {
    background: rgba(212, 180, 117, 0.16);
    border-color: var(--accent-brass);
    color: var(--accent-brass-strong);
  }
</style>
