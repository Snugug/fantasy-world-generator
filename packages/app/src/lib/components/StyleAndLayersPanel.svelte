<script lang="ts">
  import { BUILT_IN_STYLES } from '@fantasy-maps/renderer';
  import { CARTOGRAPHIC_OVERLAYS, isOverlayChecked } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const STYLE_SWATCHES: Record<string, string> = {
    'clean-atlas': 'linear-gradient(135deg, #5478a8 45%, #ebe4d5 45%)',
    'fantasy-parchment': 'linear-gradient(135deg, #d5c7a3 45%, #f1e5c6 45%)',
    'hypsometric-relief': 'linear-gradient(135deg, #3d6ba3 40%, #65af70 40%, #d2a86d 80%)',
    'biomes-climate': 'linear-gradient(135deg, #5478a8 40%, #4e8c57 40%, #c8b26b 82%)',
  };
</script>

{#if store.layersExpanded}
  <section
    class="studio-panel studio-scroller style-panel"
    aria-labelledby="style-panel-heading"
  >
    <button
      type="button"
      data-testid="toggle-style-panel"
      class="disclosure-header"
      aria-expanded="true"
      aria-controls="style-panel-body"
      title="Collapse Style & Overlays"
      onclick={() => (store.layersExpanded = false)}
    >
      <span class="header-title-group">
        <span class="material-symbols-outlined header-icon" aria-hidden="true">layers</span>
        <span id="style-panel-heading" class="panel-title">Style &amp; Overlays</span>
      </span>
      <span class="material-symbols-outlined chevron" aria-hidden="true">expand_more</span>
    </button>

    <div id="style-panel-body" class="panel-body">
      <div class="section-group" role="group" aria-label="Map Style">
        <span class="sub-heading">Map Style</span>
        <div data-testid="style-theme-group" class="style-grid">
          {#each BUILT_IN_STYLES as s (s.id)}
            {@const active = store.activeStyle.id === s.id}
            <button
              type="button"
              data-testid="style-option-{s.id}"
              class="style-btn"
              class:active
              aria-pressed={active}
              onclick={() => store.selectBuiltInStyle(s.id)}
            >
              <span
                class="style-swatch"
                style:background={STYLE_SWATCHES[s.id] ?? '#5478a8'}
                aria-hidden="true"
              ></span>
              <span class="style-name">{s.name}</span>
            </button>
          {/each}
        </div>
      </div>

      <div class="section-group units-section">
        <span class="sub-heading">Measurement Units</span>
        <div class="units-row">
          <div class="segmented distance-seg" role="group" aria-label="Distance Units">
            <button
              type="button"
              data-testid="distance-unit-metric"
              class="seg-btn"
              class:active={store.distanceUnit === 'metric'}
              aria-pressed={store.distanceUnit === 'metric'}
              onclick={() => store.setDistanceUnit('metric')}
            >
              Metric (km, m)
            </button>
            <button
              type="button"
              data-testid="distance-unit-imperial"
              class="seg-btn"
              class:active={store.distanceUnit === 'imperial'}
              aria-pressed={store.distanceUnit === 'imperial'}
              onclick={() => store.setDistanceUnit('imperial')}
            >
              Imperial (mi, ft)
            </button>
          </div>

          <div class="segmented temp-seg" role="group" aria-label="Temperature Units">
            <button
              type="button"
              data-testid="temp-unit-celsius"
              class="seg-btn"
              class:active={store.tempUnit === 'celsius'}
              aria-pressed={store.tempUnit === 'celsius'}
              onclick={() => store.setTempUnit('celsius')}
            >
              °C
            </button>
            <button
              type="button"
              data-testid="temp-unit-fahrenheit"
              class="seg-btn"
              class:active={store.tempUnit === 'fahrenheit'}
              aria-pressed={store.tempUnit === 'fahrenheit'}
              onclick={() => store.setTempUnit('fahrenheit')}
            >
              °F
            </button>
          </div>
        </div>
      </div>

      <div class="section-group overlays-section" role="group" aria-label="Cartographic Overlays">
        <span class="sub-heading">Cartographic Overlays</span>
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
              <span class="overlay-label">{overlay.label}</span>
            </label>
          {/each}
        </div>
      </div>
    </div>
  </section>
{:else}
  <button
    type="button"
    data-testid="toggle-style-panel"
    class="studio-panel layers-fab"
    aria-expanded="false"
    aria-label="Open Style & Overlays"
    title="Style & Overlays"
    onclick={() => (store.layersExpanded = true)}
  >
    <span class="material-symbols-outlined" aria-hidden="true">layers</span>
  </button>
{/if}

<style>
  .style-panel {
    pointer-events: auto;
    width: 308px;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    padding: 10px 12px;
    display: grid;
    gap: 8px;
  }

  .layers-fab {
    pointer-events: auto;
    width: 38px;
    height: 38px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--text-primary);
    cursor: pointer;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .layers-fab .material-symbols-outlined {
    font-size: 20px;
  }

  .layers-fab:hover {
    border-color: var(--accent-brass);
    color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .disclosure-header {
    width: 100%;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    background: transparent;
    border: none;
    padding: 2px 0;
    cursor: pointer;
    text-align: left;
  }

  .header-title-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .header-icon {
    font-size: 17px;
    color: var(--accent-brass);
  }

  .panel-title {
    font-family: var(--font-display);
    font-size: 15.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }

  .chevron {
    color: var(--text-secondary);
    font-size: 18px;
  }

  .panel-body {
    display: grid;
    gap: 9px;
  }

  .section-group {
    display: grid;
    gap: 5px;
  }

  .units-section,
  .overlays-section {
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
  }

  .sub-heading {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .style-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
  }

  .style-btn {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 7px;
    background: var(--panel-inset);
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    font-size: 11.5px;
    font-weight: 550;
    cursor: pointer;
    text-align: left;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .style-btn:hover {
    border-color: var(--border-strong);
    color: var(--text-primary);
    background: var(--panel-elevated);
  }

  .style-btn.active {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    color: var(--text-primary);
  }

  .style-swatch {
    width: 11px;
    height: 11px;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    flex-shrink: 0;
  }

  .style-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .units-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
  }

  .segmented {
    display: inline-flex;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 2px;
    gap: 2px;
  }

  .distance-seg {
    flex: 1;
  }

  .distance-seg .seg-btn {
    flex: 1;
  }

  .seg-btn {
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 10.5px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .seg-btn:hover {
    color: var(--text-primary);
  }

  .seg-btn.active {
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    font-weight: 650;
  }

  .overlay-list {
    display: grid;
    gap: 1.5px;
  }

  .overlay-item {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 12px;
    padding: 2px 4px;
    border-radius: 4px;
    cursor: pointer;
    color: var(--text-primary);
    transition: background-color 120ms ease;
  }

  .overlay-item:hover {
    background: rgba(255, 255, 255, 0.045);
  }

  .overlay-item input[type='checkbox'] {
    margin: 0;
    width: 13.5px;
    height: 13.5px;
    cursor: pointer;
    flex-shrink: 0;
  }

  .overlay-label {
    line-height: 1.25;
  }
</style>
