<script lang="ts">
  import { flushSync } from 'svelte';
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

  let vtActive = $state(false);
  let vtToken = 0;

  function toggleAtlas() {
    const next = !store.atlasExpanded;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const startVT = (
      document as Document & { startViewTransition?: (cb: () => void) => ViewTransition }
    ).startViewTransition;
    if (reduced || typeof startVT !== 'function') {
      store.atlasExpanded = next;
      return;
    }
    const token = ++vtToken;
    flushSync(() => {
      vtActive = true;
    });
    const vt = startVT.call(document, () => {
      flushSync(() => {
        store.atlasExpanded = next;
      });
    });
    vt.ready.catch(() => {});
    vt.finished.finally(() => {
      if (vtToken === token) vtActive = false;
    });
  }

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

<section
  class="generator-shell"
  class:collapsed={!store.atlasExpanded}
  class:vt-active={vtActive}
  aria-label="Atlas"
>
  <div class="panel-surface studio-panel" aria-hidden="true"></div>

  <button
    type="button"
    data-testid="toggle-generator-panel"
    class="disclosure-header"
    aria-expanded={store.atlasExpanded}
    aria-controls={store.atlasExpanded ? 'generator-panel-body' : undefined}
    aria-label={store.atlasExpanded ? 'Collapse Atlas' : 'Open Atlas'}
    title={store.atlasExpanded ? 'Collapse Atlas' : 'Open Atlas'}
    onclick={toggleAtlas}
  >
    <span class="header-title-group">
      <span class="material-symbols-outlined atlas-brand-icon" aria-hidden="true">explore</span>
      {#if store.atlasExpanded}
        <span id="generator-heading" class="panel-title">Atlas</span>
      {/if}
    </span>
    {#if store.atlasExpanded}
      <span class="material-symbols-outlined chevron" aria-hidden="true">
        chevron_left
      </span>
    {/if}
  </button>

  {#if store.atlasExpanded}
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
  {/if}
</section>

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
  .generator-shell {
    position: relative;
    isolation: isolate;
    width: 22rem;
    max-width: 100%;
    padding: 0.75rem 1rem;
    display: grid;
    gap: 0.75rem;
  }

  .generator-shell.collapsed {
    width: 2.5rem;
    height: 2.5rem;
    padding: 0;
    display: block;
  }

  .panel-surface {
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .generator-shell.collapsed:hover .panel-surface {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .generator-shell.vt-active .panel-surface {
    view-transition-name: atlas-surface;
  }

  .generator-shell.vt-active .atlas-brand-icon {
    view-transition-name: atlas-icon;
  }

  .generator-shell.vt-active .panel-title {
    view-transition-name: atlas-title;
  }

  .generator-shell.vt-active .chevron {
    view-transition-name: atlas-chevron;
  }

  .generator-shell.vt-active .atlas-body {
    view-transition-name: atlas-body;
  }

  .disclosure-header {
    width: 100%;
    min-height: 1.75rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
    background: transparent;
    border: none;
    border-radius: 0.5rem;
    padding: 0;
    cursor: pointer;
    text-align: left;
  }

  .generator-shell.collapsed .disclosure-header {
    height: 100%;
    justify-content: center;
  }

  .header-title-group {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .atlas-brand-icon {
    color: var(--accent-brass);
    transition: color 120ms ease;
  }

  .generator-shell.collapsed .atlas-brand-icon {
    color: var(--text-primary);
  }

  .generator-shell.collapsed:hover .atlas-brand-icon {
    color: var(--accent-brass);
  }

  .panel-title {
    font-family: var(--font-display);
    font-size: 1.25rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .chevron {
    color: var(--text-secondary);
  }

  .panel-body {
    display: grid;
    gap: 0.75rem;
    font-size: 1rem;
  }

  .atlas-body {
    display: grid;
    gap: 0.75rem;
  }

  .atlas-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0.25rem;
    padding: 0.25rem;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
  }

  .atlas-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.25rem;
    min-width: 0;
    padding: 0.25rem;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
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
    border-radius: 4px;
    padding: 0.5rem 0.75rem;
    font-size: 0.75rem;
  }

  /* Shared control styles used by every tab body (atlas/*.svelte). */
  .generator-shell :global(.section-group) {
    display: grid;
    gap: 0.5rem;
  }

  .generator-shell :global(.section-group + .section-group) {
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.75rem;
  }

  .generator-shell :global(.field-label) {
    color: var(--text-secondary);
    font-size: 1rem;
    font-weight: 500;
  }

  .generator-shell :global(.metric-readout) {
    font-family: var(--font-mono);
    font-size: 0.75rem;
    color: var(--accent-brass);
    font-weight: 600;
  }

  .generator-shell :global(:where(.field-input, .field-select)) {
    background: var(--panel-inset);
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    min-height: 2rem;
    font-size: 1rem;
  }

  .generator-shell :global(.icon-btn) {
    width: 1.75rem;
    height: 1.75rem;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    cursor: pointer;
    transition: color 120ms ease;
  }

  .generator-shell :global(.icon-btn:hover:not(:disabled)) {
    color: var(--accent-brass);
  }

  .generator-shell :global(.icon-btn:focus-visible) {
    outline: 2px solid var(--accent-brass);
    outline-offset: 2px;
    color: var(--accent-brass);
  }

  .generator-shell :global(.icon-btn:disabled) {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .generator-shell :global(.segmented) {
    display: inline-flex;
    background: var(--panel-inset);
    border: 1px solid var(--border-strong);
    border-radius: 0.5rem;
    padding: 0.25rem;
    gap: 0.25rem;
  }

  .generator-shell :global(.seg-btn) {
    background: transparent;
    color: var(--text-secondary);
    border: none;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font-size: 0.75rem;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
    transition: background-color 120ms ease, color 120ms ease;
  }

  .generator-shell :global(.seg-btn:hover) {
    color: var(--text-primary);
  }

  .generator-shell :global(.seg-btn.active) {
    background: var(--accent-brass);
    color: var(--accent-brass-ink);
    font-weight: 650;
  }

  /* A label row with a trailing on/off switch (input[type=checkbox][role=switch].switch). */
  .generator-shell :global(.switch-row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.25rem 0;
    font-size: 1rem;
    color: var(--text-primary);
    cursor: pointer;
  }

  .generator-shell :global(.switch) {
    appearance: none;
    flex-shrink: 0;
    position: relative;
    width: 2.25rem;
    height: 1.25rem;
    margin: 0;
    border-radius: 99rem;
    background: var(--panel-inset);
    border: none;
    box-shadow: inset 0 0 0 1px var(--border-strong);
    cursor: pointer;
    transition: background-color 120ms ease, box-shadow 120ms ease;
  }

  .generator-shell :global(.switch::after) {
    content: '';
    position: absolute;
    top: 0.25rem;
    left: 0.25rem;
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 50%;
    background: var(--text-muted);
    transition: transform 120ms ease, background-color 120ms ease;
  }

  .generator-shell :global(.switch:checked) {
    background: var(--accent-brass);
    box-shadow: inset 0 0 0 1px var(--accent-brass-strong);
  }

  .generator-shell :global(.switch:checked::after) {
    transform: translateX(1rem);
    background: var(--accent-brass-ink);
  }

  .generator-shell :global(.switch:focus-visible) {
    outline: 2px solid var(--accent-brass);
    outline-offset: 2px;
  }

  .generator-shell :global(.switch:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }
</style>
