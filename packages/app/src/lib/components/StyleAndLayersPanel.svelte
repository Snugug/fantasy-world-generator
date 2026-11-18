<script lang="ts">
  import { flushSync } from 'svelte';
  import { BUILT_IN_STYLES } from '@fantasy-maps/renderer';
  import { getVisibleOverlays, isOverlayChecked } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const STYLE_SWATCHES: Record<string, string> = {
    'clean-atlas': 'linear-gradient(135deg, #5478a8 45%, #ebe4d5 45%)',
    'fantasy-parchment': 'linear-gradient(135deg, #d5c7a3 45%, #f1e5c6 45%)',
    'hypsometric-relief': 'linear-gradient(135deg, #3d6ba3 40%, #65af70 40%, #d2a86d 80%)',
    'biomes-climate': 'linear-gradient(135deg, #5478a8 40%, #4e8c57 40%, #c8b26b 82%)',
  };

  let vtActive = $state(false);
  let vtToken = 0;

  function toggleStylePanel() {
    const next = !store.layersExpanded;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const startVT = (
      document as Document & { startViewTransition?: (cb: () => void) => ViewTransition }
    ).startViewTransition;
    if (reduced || typeof startVT !== 'function') {
      store.layersExpanded = next;
      return;
    }
    const token = ++vtToken;
    flushSync(() => {
      vtActive = true;
    });
    const vt = startVT.call(document, () => {
      flushSync(() => {
        store.layersExpanded = next;
      });
    });
    vt.ready.catch(() => {});
    vt.finished.finally(() => {
      if (vtToken === token) vtActive = false;
    });
  }
</script>

<section
  class="style-shell"
  class:collapsed={!store.layersExpanded}
  class:vt-active={vtActive}
  aria-label="Style & Overlays"
>
  <div class="panel-surface studio-panel" aria-hidden="true"></div>

  <button
    type="button"
    data-testid="toggle-style-panel"
    class="disclosure-header"
    aria-expanded={store.layersExpanded}
    aria-controls={store.layersExpanded ? 'style-panel-body' : undefined}
    aria-label={store.layersExpanded ? 'Collapse Style & Overlays' : 'Open Style & Overlays'}
    title={store.layersExpanded ? 'Collapse Style & Overlays' : 'Style & Overlays'}
    onclick={toggleStylePanel}
  >
    <span class="header-title-group">
      <span class="material-symbols-outlined header-icon" aria-hidden="true">layers</span>
      {#if store.layersExpanded}
        <span id="style-panel-heading" class="panel-title">
          Style &amp; Overlays
        </span>
      {/if}
    </span>
    {#if store.layersExpanded}
      <span class="material-symbols-outlined chevron" aria-hidden="true">
        expand_more
      </span>
    {/if}
  </button>

  {#if store.layersExpanded}
    <div id="style-panel-body" class="panel-body studio-scroller">
      <div class="section-group" role="group" aria-label="Style">
        <span class="sub-heading">Style</span>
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

      <div class="section-group overlays-section" role="group" aria-label="Overlays">
        <span class="sub-heading">Overlays</span>
        <div class="overlay-list">
          {#each getVisibleOverlays(store.transportTech) as overlay (overlay.id)}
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
  {/if}
</section>

<style>
  .style-shell {
    pointer-events: auto;
    position: relative;
    isolation: isolate;
    width: 21rem;
    max-width: 100%;
    max-height: 100%;
    padding: 0.75rem 1rem;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  .style-shell.collapsed {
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

  .style-shell.collapsed:hover .panel-surface {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .style-shell.vt-active .panel-surface {
    view-transition-name: layers-surface;
  }

  .style-shell.vt-active .header-icon {
    view-transition-name: layers-icon;
  }

  .style-shell.vt-active .panel-title {
    view-transition-name: layers-title;
  }

  .style-shell.vt-active .chevron {
    view-transition-name: layers-chevron;
  }

  .style-shell.vt-active .panel-body {
    view-transition-name: layers-body;
  }

  .disclosure-header {
    width: 100%;
    min-height: 1.75rem;
    flex-shrink: 0;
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

  .style-shell.collapsed .disclosure-header {
    height: 100%;
    justify-content: center;
  }

  .header-title-group {
    display: inline-flex;
    align-items: center;
    gap: 0.5rem;
  }

  .header-icon {
    color: var(--accent-brass);
    transition: color 120ms ease;
  }

  .style-shell.collapsed .header-icon {
    color: var(--text-primary);
  }

  .style-shell.collapsed:hover .header-icon {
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
    min-height: 0;
    overflow-y: auto;
    display: grid;
    gap: 0.75rem;
  }

  .section-group {
    display: grid;
    gap: 0.5rem;
  }

  .overlays-section {
    border-top: 1px solid var(--border-subtle);
    padding-top: 0.75rem;
  }

  .sub-heading {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-secondary);
  }

  .style-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }

  .style-btn {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.5rem;
    background: var(--panel-inset);
    color: var(--text-secondary);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 0.75rem;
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
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    flex-shrink: 0;
  }

  .style-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .overlay-list {
    display: grid;
    gap: 0.25rem;
  }

  .overlay-item {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 1rem;
    padding: 0.25rem;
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
    width: 1rem;
    height: 1rem;
    cursor: pointer;
    flex-shrink: 0;
  }

  .overlay-label {
    line-height: 1.25;
  }
</style>
