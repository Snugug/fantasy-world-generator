<script lang="ts">
  import { LANDMASS_TEMPLATE_OPTIONS } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  function onSeedKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      store.generate();
    }
  }
</script>

<section class="studio-panel generator-panel" aria-labelledby="generator-heading">
  <header class="panel-header">
    <h2 id="generator-heading" class="panel-title">World Atlas</h2>
    {#if store.isGenerating}
      <span class="status-pill">Forging…</span>
    {/if}
  </header>

  <button
    type="button"
    data-testid="new-map-button"
    class="primary-cta"
    disabled={store.isGenerating}
    onclick={() => store.generateNewMap()}
  >
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 8a5.5 5.5 0 0 1 9.38-3.89M13.5 8a5.5 5.5 0 0 1-9.38 3.89M12.2 1.8v2.6H9.6M3.8 14.2v-2.6h2.6"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
    <span>{store.isGenerating ? 'Forging New World…' : 'New Map'}</span>
  </button>

  <div class="controls-grid">
    <div class="control-row seed-row">
      <label for="world-seed-input" class="field-label">Seed</label>
      <div class="seed-actions">
        <input
          id="world-seed-input"
          name="worldSeed"
          data-testid="seed-input"
          type="number"
          class="field-input seed-input tabular"
          bind:value={store.worldSeed}
          onkeydown={onSeedKeydown}
        />
        <button
          type="button"
          data-testid="load-seed-button"
          class="secondary-btn"
          disabled={store.isGenerating}
          onclick={() => store.generate()}
        >
          Load Seed
        </button>
      </div>
    </div>

    <div class="control-row">
      <label for="world-aspect-select" class="field-label">Dimensions</label>
      <select
        id="world-aspect-select"
        name="aspectPreset"
        data-testid="aspect-select"
        class="field-select"
        bind:value={store.aspectPreset}
        onchange={() => store.generate()}
      >
        {#each store.aspectPresets as preset (preset.id)}
          <option value={preset.id}>{preset.label}</option>
        {/each}
      </select>
    </div>

    <div class="control-row">
      <label for="world-template-select" class="field-label">Template</label>
      <select
        id="world-template-select"
        name="template"
        data-testid="template-select"
        class="field-select"
        bind:value={store.template}
        onchange={() => store.generate()}
      >
        {#each LANDMASS_TEMPLATE_OPTIONS as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
    </div>

    <div class="slider-group">
      <div class="slider-header">
        <label for="world-cells-range" class="field-label">Mesh Detail</label>
        <span class="cell-count tabular">{store.targetCellCount.toLocaleString()} cells</span>
      </div>
      <input
        id="world-cells-range"
        name="targetCellCount"
        data-testid="cells-slider"
        type="range"
        min="10000"
        max="60000"
        step="5000"
        class="studio-range"
        bind:value={store.targetCellCount}
        onchange={() => store.generate()}
      />
    </div>
  </div>

  {#if store.errorMessage}
    <div class="error-banner" role="alert">{store.errorMessage}</div>
  {/if}

  {#if store.summary}
    <div
      data-testid="world-summary"
      data-seed={store.summary.meta.worldSeed}
      data-template={store.summary.meta.params.template}
      data-aspect={store.summary.meta.params.aspectPreset ?? '16:9'}
      data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
      class="summary-footer tabular"
    >
      <div class="summary-stats">
        {store.summary.polities.length} polities · {store.summary.settlements.length} settlements · {store.summary.riverCount} rivers
      </div>
      <div class="summary-hint">Click any settlement on the map to inspect</div>
    </div>
  {/if}
</section>

<style>
  .generator-panel {
    width: 300px;
    padding: 13px 14px;
    display: grid;
    gap: 10px;
  }

  .panel-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .panel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 16px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }

  .status-pill {
    font-size: 11px;
    color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    border: 1px solid rgba(212, 180, 117, 0.35);
    border-radius: 999px;
    padding: 1px 8px;
  }

  .primary-cta {
    width: 100%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    border: 1px solid var(--accent-brass-strong);
    border-radius: 6px;
    padding: 7px 12px;
    font-size: 13px;
    font-weight: 650;
    cursor: pointer;
    transition: background-color 140ms ease, transform 100ms ease;
  }

  .primary-cta:hover:not(:disabled) {
    background: var(--accent-brass-strong);
  }

  .primary-cta:disabled {
    opacity: 0.65;
    cursor: progress;
  }

  .controls-grid {
    display: grid;
    gap: 8px;
    font-size: 12.5px;
  }

  .control-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .field-label {
    color: var(--text-secondary);
    font-weight: 500;
  }

  .seed-actions {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .field-input,
  .field-select {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 4px 7px;
    font-size: 12.5px;
  }

  .seed-input {
    width: 92px;
    font-family: var(--font-mono);
    font-size: 12px;
  }

  .field-select {
    width: 162px;
    cursor: pointer;
  }

  .secondary-btn {
    background: var(--panel-elevated);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 4px 8px;
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
    transition: border-color 140ms ease, background-color 140ms ease;
  }

  .secondary-btn:hover:not(:disabled) {
    border-color: var(--accent-brass);
    background: #232b39;
  }

  .secondary-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .slider-group {
    display: grid;
    gap: 3px;
  }

  .slider-header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }

  .cell-count {
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--text-muted);
  }

  .error-banner {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    border-radius: 6px;
    padding: 6px 8px;
    font-size: 12px;
  }

  .summary-footer {
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
    display: grid;
    gap: 4px;
  }

  .summary-stats {
    font-size: 11.5px;
    color: var(--accent-sage);
  }

  .summary-hint {
    font-size: 11px;
    color: var(--text-muted);
  }
</style>
