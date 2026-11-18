<script lang="ts">
  import { untrack } from 'svelte';
  import { BUILT_IN_STYLES } from '@fantasy-maps/renderer';
  import { createCornerPanelTransition } from '../panelTransition.js';
  import { getVisibleOverlays, isOverlayChecked } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store }: { store: WorldStudioStore } = $props();

  const STYLE_SWATCHES: Record<string, string> = {
    'clean-atlas': 'linear-gradient(135deg, #5478a8 45%, #ebe4d5 45%)',
    'fantasy-parchment': 'linear-gradient(135deg, #d5c7a3 45%, #f1e5c6 45%)',
    'hypsometric-relief': 'linear-gradient(135deg, #3d6ba3 40%, #65af70 40%, #d2a86d 80%)',
    'biomes-climate': 'linear-gradient(135deg, #5478a8 40%, #4e8c57 40%, #c8b26b 82%)',
  };

  let showContent = $state(untrack(() => store.layersExpanded));

  let shellEl: HTMLElement | undefined = $state();
  let surfaceEl: HTMLElement | undefined = $state();
  let clipEl: HTMLElement | undefined = $state();
  let toggleBtnEl: HTMLButtonElement | undefined = $state();
  let titleEl: HTMLElement | undefined = $state();
  let bodyEl: HTMLElement | undefined = $state();

  const panelTx = createCornerPanelTransition('bottom-right');

  $effect(() => {
    if (store.layersExpanded && !showContent) showContent = true;
    else if (!store.layersExpanded && showContent && !panelTx.isClosing) showContent = false;
  });

  function toggleStylePanel() {
    panelTx.toggle(
      !store.layersExpanded,
      {
        shellEl,
        surfaceEl,
        clipEl,
        toggleBtnEl,
        fadeEls: () => [titleEl, bodyEl],
      },
      (v) => (store.layersExpanded = v),
      (v) => (showContent = v),
    );
  }
</script>

<section
  bind:this={shellEl}
  class="style-shell"
  class:collapsed={!showContent}
  aria-label="Style & Overlays"
>
  <div bind:this={surfaceEl} class="panel-surface studio-panel" aria-hidden="true"></div>

  <div bind:this={clipEl} class="panel-clip">
    {#if showContent}
      <div bind:this={bodyEl} id="style-panel-body" class="panel-body studio-scroller">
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

        <div class="section-group" role="group" aria-label="Overlays">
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

    <div class="panel-bar">
      {#if showContent}
        <span bind:this={titleEl} id="style-panel-heading" class="panel-title">
          Style &amp; Overlays
        </span>
      {/if}
      <button
        bind:this={toggleBtnEl}
        type="button"
        data-testid="toggle-style-panel"
        class="corner-toggle"
        class:active={store.layersExpanded}
        aria-expanded={store.layersExpanded}
        aria-controls={showContent ? 'style-panel-body' : undefined}
        aria-label={store.layersExpanded ? 'Collapse Style & Overlays' : 'Open Style & Overlays'}
        title={store.layersExpanded ? 'Collapse Style & Overlays' : 'Style & Overlays'}
        onclick={toggleStylePanel}
      >
        <span class="material-symbols-outlined" aria-hidden="true">layers</span>
      </button>
    </div>
  </div>
</section>

<style>
  .style-shell {
    pointer-events: auto;
    position: relative;
    isolation: isolate;
    width: 19rem;
    max-width: 100%;
    max-height: 100%;
    display: flex;
    flex-direction: column;
  }

  .style-shell.collapsed {
    width: auto;
  }

  .panel-surface {
    position: absolute;
    bottom: 0;
    right: 0;
    width: 100%;
    height: 100%;
    z-index: -1;
    pointer-events: none;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .style-shell.collapsed:hover .panel-surface {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .panel-clip {
    min-height: 0;
    max-height: 100%;
    display: flex;
    flex-direction: column;
  }

  .panel-body {
    min-height: 0;
    overflow-y: auto;
    border-bottom: 1px solid var(--border-subtle);
    padding: 0.75rem;
    display: grid;
    gap: 0;
  }

  .section-group {
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 0;
  }

  .section-group:first-child {
    padding-top: 0;
  }

  .section-group:last-child {
    padding-bottom: 0;
  }

  .section-group + .section-group {
    border-top: 1px solid var(--border-subtle);
  }

  .panel-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.25rem;
  }

  .style-shell:not(.collapsed) .panel-bar {
    justify-content: space-between;
    padding-left: 0.75rem;
  }

  .corner-toggle {
    padding: 0.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 1px solid transparent;
    border-radius: 0.5rem;
    color: var(--text-primary);
    cursor: pointer;
    flex-shrink: 0;
    transition: color 120ms ease;
  }

  .corner-toggle.active,
  .corner-toggle:hover {
    color: var(--accent-brass);
  }

  .panel-title {
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.25;
    color: var(--text-primary);
    user-select: none;
  }

  .sub-heading {
    font-size: 0.75rem;
    font-weight: 400;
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
    font-weight: 400;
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
    font-weight: 500;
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
    font-size: 0.75rem;
    font-weight: 400;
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
