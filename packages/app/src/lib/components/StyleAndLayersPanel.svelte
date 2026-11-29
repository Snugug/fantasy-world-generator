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

  function onShellKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && store.layersExpanded) {
      e.preventDefault();
      e.stopPropagation();
      toggleStylePanel();
      toggleBtnEl?.focus();
    }
  }
</script>

<!-- Handles Escape dismissal for interactive controls inside this panel. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section
  bind:this={shellEl}
  class="style-shell"
  class:collapsed={!showContent}
  aria-label="Style & Overlays"
  onkeydown={onShellKeyDown}
>
  <div bind:this={surfaceEl} class="panel-surface studio-panel" aria-hidden="true"></div>

  <div bind:this={clipEl} class="panel-clip">
    {#if showContent}
      <div bind:this={bodyEl} id="style-panel-body" class="panel-body studio-scroller">
        <div class="section-group" role="group" aria-label="Style">
          <div data-testid="style-theme-group" class="style-grid">
            {#each BUILT_IN_STYLES as s (s.id)}
              {@const active = store.activeStyle.id === s.id}
              <button
                type="button"
                data-testid="style-option-{s.id}"
                class="style-btn"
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
          <div class="overlay-pills">
            {#each getVisibleOverlays(store.builtTransportTech, store.summary?.hasTectonics ?? false) as overlay (overlay.id)}
              {@const active = isOverlayChecked(store.activeStyle, overlay.id)}
              <button
                type="button"
                data-testid={overlay.testId}
                class="overlay-pill"
                aria-pressed={active}
                onclick={() => store.toggleOverlay(overlay.id, !active)}
              >
                {overlay.label}
              </button>
            {/each}
          </div>
        </div>
      </div>
    {/if}

    <div class="panel-bar">
      {#if showContent}
        <h2 bind:this={titleEl} id="style-panel-heading" class="panel-title">
          Style &amp; Overlays
        </h2>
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
    margin: 0;
    font-family: var(--font-display);
    font-size: 1rem;
    font-weight: 500;
    line-height: 1.25;
    color: var(--text-primary);
    user-select: none;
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

  .style-btn[aria-pressed='true'] {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.14);
    color: var(--text-primary);
  }

  @media (hover: hover) {
    .style-btn:hover {
      border-color: var(--border-strong);
      color: var(--text-primary);
      background: var(--panel-elevated);
    }

    .style-btn[aria-pressed='true']:hover {
      border-color: var(--accent-brass-strong);
      background: rgba(212, 180, 117, 0.22);
    }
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

  .overlay-pills {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.5rem;
  }

  .overlay-pill {
    min-width: 0;
    padding: 0.25rem 0.5rem;
    background: var(--panel-inset);
    color: var(--text-muted);
    border: 1px solid var(--border-subtle);
    border-radius: 4px;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.25;
    text-align: center;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    cursor: pointer;
    user-select: none;
    transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;
  }

  .overlay-pill[aria-pressed='true'] {
    border-color: var(--accent-brass);
    background: rgba(212, 180, 117, 0.18);
    color: var(--text-primary);
  }

  @media (hover: hover) {
    .overlay-pill:hover {
      border-color: var(--border-strong);
      color: var(--text-primary);
      background: var(--panel-elevated);
    }

    .overlay-pill[aria-pressed='true']:hover {
      border-color: var(--accent-brass-strong);
      background: rgba(212, 180, 117, 0.26);
    }
  }
</style>
