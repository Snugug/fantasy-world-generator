<script lang="ts">
  import { uiPanelsSlice } from '../persistence/slices/index.js';
  import { createCornerPanelTransition } from '../panelTransition.js';
  import { mapLegend } from '../map-legend.js';
  import type { WorldStudioStore } from '../worldStore.svelte.js';
  import MapKeySample from './MapKeySample.svelte';

  let { store }: { store: WorldStudioStore } = $props();

  // The key to everything the map draws, in the colours of the style shown (owner, 2026-11-25:
  // "all of the visuals", not biomes alone). The test ids keep the names the biome guide had.
  const sections = $derived(
    mapLegend(
      store.activeStyle,
      store.builtTransportTech,
      store.summary?.religions ?? [],
      store.summary?.languages ?? [],
      store.summary?.cultures ?? [],
      { hasTectonics: store.summary?.hasTectonics ?? false },
    ),
  );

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
  aria-label="Map Key"
>
  <div bind:this={surfaceEl} class="panel-surface studio-panel" aria-hidden="true"></div>

  <div bind:this={clipEl} class="panel-clip">
    <div class="panel-bar">
      {#if showContent}
        <h2 bind:this={titleEl} id="biome-guide-heading" class="panel-title">Map Key</h2>
      {/if}
      <button
        bind:this={toggleBtnEl}
        type="button"
        data-testid="biome-info-button"
        class="corner-toggle"
        class:active={open}
        aria-expanded={open}
        aria-controls={showContent ? 'biome-info-popover' : undefined}
        aria-label={open ? 'Collapse Map Key' : 'Map Key'}
        title={open ? 'Collapse Map Key' : 'Map Key'}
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
        {#each sections as section (section.id)}
          <section class="key-section" data-testid="map-key-section-{section.id}" aria-labelledby="map-key-{section.id}">
            <h3 id="map-key-{section.id}" class="key-heading">{section.title}</h3>
            <dl class="biome-list">
              {#each section.entries as entry (entry.id)}
                <div
                  class="biome-item"
                  data-testid={entry.id.startsWith('biome-')
                    ? `biome-guide-item-${entry.id.slice(6)}`
                    : `map-key-item-${entry.id}`}
                >
                  <dt class="biome-term">
                    <MapKeySample sample={entry.sample} />
                    <span class="biome-name">{entry.label}</span>
                  </dt>
                  {#if entry.description}
                    <dd class="biome-desc">{entry.description}</dd>
                  {/if}
                </div>
              {/each}
            </dl>
          </section>
        {/each}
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

  .key-section + .key-section {
    margin-top: 0.75rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--border-subtle);
  }

  .key-heading {
    margin: 0 0 0.5rem;
    font-size: 0.75rem;
    font-weight: 500;
    text-transform: uppercase;
    color: var(--accent-brass);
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

  .biome-name {
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .biome-desc {
    margin: 0;
    padding-left: 3.5rem;
    font-size: 0.75rem;
    font-weight: 400;
    line-height: 1.4;
    color: var(--text-secondary);
  }
</style>
