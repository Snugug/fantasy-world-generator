<script lang="ts">
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { createCornerPanelTransition } from '../panelTransition.js';
  import { BIOME_GUIDE_ENTRIES } from '../studioHelpers.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';

  let { store: _store }: { store: WorldStudioStore } = $props();

  let open = $state(uiPanelsSlice.value.biomeGuideOpen);
  let showContent = $state(uiPanelsSlice.value.biomeGuideOpen);

  let shellEl: HTMLElement | undefined = $state();
  let surfaceEl: HTMLElement | undefined = $state();
  let clipEl: HTMLElement | undefined = $state();
  let toggleBtnEl: HTMLButtonElement | undefined = $state();
  let titleEl: HTMLElement | undefined = $state();
  let bodyEl: HTMLElement | undefined = $state();

  const panelTx = createCornerPanelTransition('top-right');

  function setGuideOpen(next: boolean) {
    open = next;
    if (uiPanelsSlice.value.biomeGuideOpen !== next) {
      uiPanelsSlice.update((p) => {
        p.biomeGuideOpen = next;
      });
    }
  }

  function toggleBiomeGuide() {
    panelTx.toggle(
      !open,
      {
        shellEl,
        surfaceEl,
        clipEl,
        toggleBtnEl,
        fadeEls: () => [titleEl, bodyEl],
      },
      setGuideOpen,
      (v) => (showContent = v),
    );
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && open) {
      toggleBiomeGuide();
      toggleBtnEl?.focus();
    }
  }}
/>

<section
  bind:this={shellEl}
  class="biome-shell"
  class:collapsed={!showContent}
  aria-label="Biome Guide"
>
  <div bind:this={surfaceEl} class="panel-surface studio-panel" aria-hidden="true"></div>

  <div bind:this={clipEl} class="panel-clip">
    <div class="panel-bar">
      {#if showContent}
        <h2 bind:this={titleEl} id="biome-guide-heading" class="panel-title">Biome Guide</h2>
      {/if}
      <button
        bind:this={toggleBtnEl}
        type="button"
        data-testid="biome-info-button"
        class="corner-toggle"
        class:active={open}
        aria-expanded={open}
        aria-controls={showContent ? 'biome-info-popover' : undefined}
        aria-label={open ? 'Collapse Biome Guide' : 'Biome Guide'}
        title={open ? 'Collapse Biome Guide' : 'Biome Guide'}
        onclick={toggleBiomeGuide}
      >
        <span class="material-symbols-outlined" aria-hidden="true">info</span>
      </button>
    </div>

    {#if showContent}
      <div
        bind:this={bodyEl}
        id="biome-info-popover"
        data-testid="biome-info-popover"
        role="region"
        aria-labelledby="biome-guide-heading"
        class="panel-body studio-scroller"
      >
        <dl class="biome-list">
          {#each BIOME_GUIDE_ENTRIES as biome (biome.id)}
            <div class="biome-item" data-testid="biome-guide-item-{biome.id}">
              <dt class="biome-term">
                <span
                  class="biome-swatch"
                  style:background-color={biome.swatchHex}
                  aria-hidden="true"
                ></span>
                <span class="biome-name">{biome.label}</span>
              </dt>
              <dd class="biome-desc">{biome.description}</dd>
            </div>
          {/each}
        </dl>
      </div>
    {/if}
  </div>
</section>

<style>
  .biome-shell {
    pointer-events: auto;
    position: relative;
    isolation: isolate;
    width: 21rem;
    max-width: 100%;
    max-height: 24rem;
    min-height: 0;
    flex: 0 1 auto;
    display: flex;
    flex-direction: column;
  }

  .biome-shell.collapsed {
    width: auto;
  }

  .panel-surface {
    position: absolute;
    top: 0;
    right: 0;
    width: 100%;
    height: 100%;
    z-index: -1;
    pointer-events: none;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .biome-shell.collapsed:hover .panel-surface {
    border-color: var(--accent-brass);
    background: var(--panel-elevated);
  }

  .panel-clip {
    min-height: 0;
    max-height: 100%;
    display: flex;
    flex-direction: column;
  }

  .panel-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.25rem;
  }

  .biome-shell:not(.collapsed) .panel-bar {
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

  .panel-body {
    min-height: 0;
    overflow-y: auto;
    border-top: 1px solid var(--border-subtle);
    padding: 0.75rem;
  }

  .biome-list {
    margin: 0;
    display: grid;
    gap: 0;
  }

  .biome-item {
    display: grid;
    gap: 0.25rem;
    padding: 0.5rem 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  }

  .biome-item:first-child {
    padding-top: 0;
  }

  .biome-item:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }

  .biome-term {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .biome-swatch {
    width: 0.75rem;
    height: 0.75rem;
    border-radius: 3px;
    border: 1px solid rgba(255, 255, 255, 0.24);
    flex-shrink: 0;
  }

  .biome-name {
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .biome-desc {
    margin: 0;
    padding-left: 1.25rem;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.4;
    color: var(--text-secondary);
  }
</style>
