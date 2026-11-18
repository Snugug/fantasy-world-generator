<script lang="ts">
  import type { AtlasTab } from '../persistence/slices/ui-panels.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import AtlasGeographyTab from './atlas/AtlasGeographyTab.svelte';
  import AtlasRealmsTab from './atlas/AtlasRealmsTab.svelte';
  import AtlasUnitsTab from './atlas/AtlasUnitsTab.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  const ATLAS_TAB_DEFS: readonly { id: AtlasTab; label: string; icon: string }[] = [
    { id: 'geography', label: 'Geography', icon: 'public' },
    { id: 'realms', label: 'Realms', icon: 'castle' },
    { id: 'units', label: 'Units', icon: 'straighten' },
  ];

  function onTabKeydown(e: KeyboardEvent) {
    const i = ATLAS_TAB_DEFS.findIndex((t) => t.id === store.atlasTab);
    const n = ATLAS_TAB_DEFS.length;
    let next: number;
    switch (e.key) {
      case 'ArrowRight':
        next = (i + 1) % n;
        break;
      case 'ArrowLeft':
        next = (i - 1 + n) % n;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = n - 1;
        break;
      default:
        return;
    }
    e.preventDefault();
    const id = ATLAS_TAB_DEFS[next]!.id;
    store.atlasTab = id;
    document.getElementById(`atlas-tab-${id}`)?.focus();
  }
</script>

{#if store.atlasExpanded}
  <section class="studio-panel generator-panel" aria-labelledby="generator-heading">
    <button
      type="button"
      data-testid="toggle-generator-panel"
      class="disclosure-header"
      aria-expanded="true"
      aria-controls="generator-panel-body"
      title="Collapse Atlas"
      onclick={() => (store.atlasExpanded = false)}
    >
      <span id="generator-heading" class="panel-title">Atlas</span>
      <span class="header-right">
        <span class="material-symbols-outlined chevron" aria-hidden="true">chevron_left</span>
      </span>
    </button>

    <div id="generator-panel-body" class="atlas-body">
      <div class="atlas-tabs" role="tablist" aria-label="Atlas sections">
        {#each ATLAS_TAB_DEFS as t (t.id)}
          <button
            type="button"
            role="tab"
            id="atlas-tab-{t.id}"
            data-testid="atlas-tab-{t.id}"
            class="atlas-tab"
            aria-selected={store.atlasTab === t.id}
            aria-controls="atlas-tabpanel"
            tabindex={store.atlasTab === t.id ? 0 : -1}
            onclick={() => (store.atlasTab = t.id)}
            onkeydown={onTabKeydown}
          >
            <span class="material-symbols-outlined" aria-hidden="true">{t.icon}</span>{t.label}
          </button>
        {/each}
      </div>

      <div
        id="atlas-tabpanel"
        role="tabpanel"
        aria-labelledby="atlas-tab-{store.atlasTab}"
        class="panel-body"
      >
        {#if store.atlasTab === 'geography'}
          <AtlasGeographyTab {store} />
        {:else if store.atlasTab === 'realms'}
          <AtlasRealmsTab {store} />
        {:else}
          <AtlasUnitsTab {store} />
        {/if}
      </div>

      <!-- The loading overlay shows the error while it is up; one alert at a time. -->
      {#if store.errorMessage && !store.progress?.error}
        <div class="error-banner" role="alert">{store.errorMessage}</div>
      {/if}
    </div>
  </section>
{:else}
  <button
    type="button"
    data-testid="toggle-generator-panel"
    class="studio-panel atlas-collapsed-btn"
    aria-expanded="false"
    aria-label="Open Atlas"
    title="Open Atlas"
    onclick={() => (store.atlasExpanded = true)}
  >
    <span class="material-symbols-outlined" aria-hidden="true">explore</span>
  </button>
{/if}

<!-- Machine-readable world facts for E2E; rendered once, never visible. -->
{#if store.summary}
  <div
    hidden
    data-testid="world-summary"
    data-seed={store.summary.meta.worldSeed}
    data-template={store.summary.meta.params.template}
    data-aspect={store.summary.meta.params.aspectPreset ?? store.aspectPreset}
    data-rotation={store.summary.meta.params.rotationQuarterTurns ?? store.rotationQuarterTurns}
    data-climate={store.summary.meta.params.climateBand ?? store.climateBand}
    data-width-km={store.summary.meta.params.mapWidthKm ?? store.mapWidthKm}
    data-cells={store.summary.meta.params.targetCellCount}
    data-bounds="{store.summary.meta.bounds.minLon},{store.summary.meta.bounds.minLat},{store.summary.meta.bounds.maxLon},{store.summary.meta.bounds.maxLat}"
    data-polities={store.summary.polities.length}
    data-settlements={store.summary.settlements.length}
    data-rivers={store.summary.riverCount}
  ></div>
{/if}

<style>
  .generator-panel {
    width: 312px;
    padding: 10px 12px;
    display: grid;
    gap: 9px;
  }

  .atlas-collapsed-btn {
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

  .atlas-collapsed-btn:hover {
    border-color: var(--accent-brass);
    color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .atlas-collapsed-btn .material-symbols-outlined {
    font-size: 20px;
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

  .panel-title {
    font-family: var(--font-display);
    font-size: 15.5px;
    font-weight: 600;
    letter-spacing: 0.01em;
    color: var(--text-primary);
  }

  .header-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .chevron {
    color: var(--text-secondary);
    font-size: 20px;
  }

  .panel-body {
    display: grid;
    gap: 9px;
    font-size: 12px;
  }

  .atlas-body {
    display: grid;
    gap: 9px;
  }

  .atlas-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 2px;
    padding: 2px;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 7px;
  }

  .atlas-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3.5px;
    min-width: 0;
    padding: 4px 3px;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 5px;
    font-size: 11.5px;
    font-weight: 560;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .atlas-tab .material-symbols-outlined {
    font-size: 20px;
  }

  .atlas-tab:hover {
    color: var(--text-primary);
    background: var(--panel-elevated);
  }

  .atlas-tab[aria-selected='true'] {
    background: rgba(212, 180, 117, 0.16);
    color: var(--text-primary);
    box-shadow: inset 0 0 0 1px var(--accent-brass);
  }

  .atlas-tab[aria-selected='true'] .material-symbols-outlined {
    color: var(--accent-brass);
  }

  .atlas-tab:focus-visible {
    outline: 2px solid var(--accent-brass);
    outline-offset: 1px;
  }

  .error-banner {
    background: var(--danger-bg);
    border: 1px solid var(--danger-border);
    color: var(--danger-text);
    border-radius: 6px;
    padding: 5px 8px;
    font-size: 11.5px;
  }

  /* Shared control styles used by every tab body (atlas/*.svelte). */
  .generator-panel :global(.section-group) {
    display: grid;
    gap: 5px;
  }

  .generator-panel :global(.section-group + .section-group) {
    border-top: 1px solid var(--border-subtle);
    padding-top: 8px;
  }

  .generator-panel :global(.field-label) {
    color: var(--text-secondary);
    font-size: 12px;
    font-weight: 500;
  }

  .generator-panel :global(:where(.field-input, .field-select)) {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 4px 7px;
    font-size: 12px;
  }

  .generator-panel :global(.icon-btn) {
    width: 28px;
    height: 28px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--panel-elevated);
    color: var(--text-secondary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    cursor: pointer;
    transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;
  }

  .generator-panel :global(.icon-btn:hover:not(:disabled)) {
    border-color: var(--accent-brass);
    color: var(--text-primary);
  }

  .generator-panel :global(.icon-btn:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }

  .generator-panel :global(.icon-btn.locked) {
    color: var(--accent-brass);
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
  }

  .generator-panel :global(.segmented) {
    display: inline-flex;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 6px;
    padding: 2px;
    gap: 2px;
  }

  .generator-panel :global(.seg-btn) {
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

  .generator-panel :global(.seg-btn:hover) {
    color: var(--text-primary);
  }

  .generator-panel :global(.seg-btn.active) {
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    font-weight: 650;
  }

  /* A label row with a trailing on/off switch (input[type=checkbox][role=switch].switch). */
  .generator-panel :global(.switch-row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 3px 0;
    font-size: 12px;
    color: var(--text-primary);
    cursor: pointer;
  }

  .generator-panel :global(.switch) {
    appearance: none;
    flex-shrink: 0;
    position: relative;
    width: 28px;
    height: 16px;
    margin: 0;
    border-radius: 999px;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease;
  }

  .generator-panel :global(.switch::after) {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--text-muted);
    transition: transform 120ms ease, background-color 120ms ease;
  }

  .generator-panel :global(.switch:checked) {
    background: var(--accent-brass);
    border-color: var(--accent-brass-strong);
  }

  .generator-panel :global(.switch:checked::after) {
    transform: translateX(12px);
    background: var(--accent-brass-ink);
  }

  .generator-panel :global(.switch:focus-visible) {
    outline: 2px solid var(--accent-brass);
    outline-offset: 2px;
  }

  .generator-panel :global(.switch:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
